import express from "express";
import mongoose from "mongoose";
import Interview from "../models/Interview.js";
import authMiddleware, { recheckAuthorization, sendAuthorizationError } from "../middleware/authMiddleware.js";
import { getInterviewPracticeStatuses } from "../utils/interviewPracticeStatus.js";
import { pageMetadata, parsePaginatedQuery } from "../utils/pagination.js";

const router = express.Router();
const interviewDifficulties = new Set(Interview.schema.path("difficulty").enumValues);
const listQueryKeys = ["page", "limit", "search", "difficulty"];
const interviewListFields = "_id user title category difficulty status startedAt completedAt createdAt updatedAt __v";

function parseInterviewListQuery(rawQuery) {
  const parsed = parsePaginatedQuery(rawQuery, listQueryKeys);
  if (!parsed) return null;
  const search = parsed.params.get("search") ?? "";
  const difficulty = parsed.params.get("difficulty");
  if ([...search].length > 100 || (difficulty !== undefined && !interviewDifficulties.has(difficulty))) return null;
  return { ...parsed.pagination, search: search.trim(), difficulty };
}

async function listInterviewPage(user, { page, limit, search, difficulty }) {
  const ownerFilter = { user, $expr: { $eq: [{ $type: "$user" }, "objectId"] } };
  const filter = { ...ownerFilter };
  if (search) filter.title = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  if (difficulty) filter.difficulty = difficulty;

  const filteredCount = Interview.countDocuments(filter).exec();
  const [interviews, totalRecords, totalInterviews] = await Promise.all([
    Interview.find(filter, interviewListFields).sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit).limit(limit).exec(),
    filteredCount,
    search || difficulty ? Interview.countDocuments(ownerFilter).exec() : filteredCount,
  ]);
  return { interviews, metadata: { totalInterviews, pagination: pageMetadata({ page, limit }, totalRecords) } };
}

// POST: Create a new interview
router.post("/", authMiddleware, async (req, res) => {
  try {
    const { title, category, difficulty } = req.body ?? {};
    const user = req.user.userId;

    if ([title, category, difficulty].some((value) => value == null || value === "")) {
      return res.status(400).json({
        success: false,
        message: "All fields are required",
      });
    }
    if (typeof title !== "string" || !title.trim() ||
        typeof category !== "string" || !category.trim() ||
        !interviewDifficulties.has(difficulty)) {
      return res.status(400).json({
        success: false,
        message: "Provide a valid title, category, and difficulty",
      });
    }

    await recheckAuthorization(req);
    const interview = await Interview.create({
      user,
      title,
      category,
      difficulty,
    });

    res.status(201).json({
      success: true,
      message: "Interview created successfully",
      interview,
    });
  } catch (error) {
    if (sendAuthorizationError(res, error)) return;
    if (error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError) {
      return res.status(400).json({
        success: false,
        message: "Invalid interview details",
      });
    }
    res.status(500).json({
      success: false,
      message: "Failed to create interview",
    });
  }
});

// Retrieve owned interviews, with pagination when query parameters are supplied.
router.get("/", authMiddleware, async (req, res) => {
  try {
    const queryStart = req.originalUrl.indexOf("?");
    const rawQuery = queryStart === -1 ? "" : req.originalUrl.slice(queryStart + 1);
    const query = rawQuery ? parseInterviewListQuery(rawQuery) : null;
    if (rawQuery && !query) {
      return res.status(400).json({ success: false, message: "Invalid interview list parameters" });
    }

    const user = req.user.userId;
    const { interviews, metadata } = query ? await listInterviewPage(user, query) : {
      interviews: await Interview.find({ user }).sort({ createdAt: -1 }),
    };
    const practiceStatuses = await getInterviewPracticeStatuses(
      interviews.map((interview) => interview._id),
      user
    );
    const interviewsWithPracticeStatus = interviews.map((interview) => ({
      ...interview.toObject(),
      practiceStatus: practiceStatuses.get(String(interview._id)) || "scheduled",
    }));

    res.status(200).json({
      success: true,
      count: interviews.length,
      interviews: interviewsWithPracticeStatus,
      ...metadata,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to fetch interviews",
    });
  }
});


// PATCH: Update an interview belonging to the authenticated user
router.patch("/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    // 1. Validate the interview ID
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid interview ID",
      });
    }

    // 2. Allow only specific fields to be updated
    const allowedFields = [
      "title",
      "category",
      "difficulty",
      "status",
    ];

    const updates = {};

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    // 3. Check whether valid fields were provided
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "Provide at least one valid field to update",
      });
    }

    // 4. Update only an interview owned by the authenticated user
    await recheckAuthorization(req);
    const interview = await Interview.findOneAndUpdate(
      {
        _id: id,
        user: req.user.userId,
      },
      { $set: updates },
      {
        returnDocument: "after",
        runValidators: true,
      }
    );

    // 5. Check whether the interview exists and belongs to the user
    if (!interview) {
      return res.status(404).json({
        success: false,
        message: "Interview not found",
      });
    }

    // 6. Return the updated interview
    return res.status(200).json({
      success: true,
      message: "Interview updated successfully",
      interview,
    });
  } catch (error) {
    if (sendAuthorizationError(res, error)) return;
    return res.status(500).json({
      success: false,
      message: "Failed to update interview",
    });
  }
});

// DELETE: Delete an interview belonging to the authenticated user
router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    // 1. Validate the interview ID
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid interview ID",
      });
    }

    // 2. Delete only an interview owned by the authenticated user
    await recheckAuthorization(req);
    const interview = await Interview.findOneAndDelete({
      _id: id,
      user: req.user.userId,
    });

    // 3. Check whether the interview exists and belongs to the user
    if (!interview) {
      return res.status(404).json({
        success: false,
        message: "Interview not found",
      });
    }

    // 4. Return success response
    return res.status(200).json({
      success: true,
      message: "Interview deleted successfully",
      interview,
    });
  } catch (error) {
    if (sendAuthorizationError(res, error)) return;
    return res.status(500).json({
      success: false,
      message: "Failed to delete interview",
    });
  }
});

// Retrieve one interview by ID
router.get("/:id", authMiddleware, async (req, res) => {
  try {
    const { id } = req.params;

    // 1. Validate the interview ID
    if (!mongoose.isValidObjectId(id)) { 
      return res.status(400).json({ 
        success: false, 
        message: "Invalid interview ID",
      }); 
    }

    // 2. Find the interview owned by the authenticated user
    const interview = await Interview.findOne({ 
      _id: id, 
      user: req.user.userId, 
    });

    // 3. Check whether the interview exists and belongs to the user
    if (!interview) {
      return res.status(404).json({ 
        success: false, 
        message: "Interview not found", 
      });
    }

    const practiceStatuses = await getInterviewPracticeStatuses([interview._id], req.user.userId);

    // 4. Return the interview
    return res.status(200).json({ 
      success: true, 
      interview: {
        ...interview.toObject(),
        practiceStatus: practiceStatuses.get(String(interview._id)) || "scheduled",
      },
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Failed to fetch interview",
    });
  }
});

export default router;
