import mongoose from "mongoose";
import Interview from "../models/Interview.js";
import Question from "../models/Question.js";
import User from "../models/User.js";
import { readBsonNumber } from "../utils/accountState.js";
import { ACCOUNT_STATE_PROJECTION } from "../utils/adminAccountState.js";
import { DIFFICULTIES, id, ownerSummary, parseQuery, text, timestamp } from "./adminInterviewsService.js";

const LIST_KEYS = ["page", "limit", "search", "category", "difficulty", "interviewId", "sortBy", "sortOrder"];
const QUESTION_FIELDS = {
  _id: 1, interview: 1, questionText: 1, category: 1, difficulty: 1, createdAt: 1,
  order: { $cond: [
    { $and: [{ $isNumber: "$order" }, { $gte: ["$order", 0] }, { $lte: ["$order", Number.MAX_VALUE] }] },
    { $convert: { input: "$order", to: "double", onError: null } },
    null,
  ] },
};
const INTERVIEW_FIELDS = { _id: 1, user: 1, title: 1, category: 1, difficulty: 1, createdAt: 1 };
const QUERY_OPTIONS = { maxTimeMS: 3_000, collation: { locale: "simple" }, promoteValues: false };

export function parseAdminQuestionsQuery(rawQuery) {
  const parsed = parseQuery(rawQuery, LIST_KEYS);
  if (!parsed) return null;
  const { params, pagination } = parsed;
  const search = params.get("search") ?? "";
  const rawCategory = params.get("category");
  const category = rawCategory?.trim();
  const difficulty = params.get("difficulty");
  const interviewId = params.get("interviewId");
  const sortBy = params.get("sortBy") ?? "createdAt";
  const sortOrder = params.get("sortOrder") ?? "desc";
  if ([...search].length > 100 || (rawCategory !== undefined && (!category || [...rawCategory].length > 100)) ||
      (difficulty !== undefined && !DIFFICULTIES.includes(difficulty)) ||
      (interviewId !== undefined && !/^[0-9a-f]{24}$/i.test(interviewId)) ||
      !["questionText", "createdAt", "difficulty"].includes(sortBy) || !["asc", "desc"].includes(sortOrder)) return null;
  return { ...pagination, search: search.trim(), category, difficulty, interviewId, sortBy, sortOrder };
}

const scalar = (field, type) => ({ $eq: [{ $type: field }, type] });

function lookup(model, localField, as, fields) {
  return { $lookup: {
    from: model.collection.name, localField, foreignField: "_id", as,
    let: { reference: "$" + localField },
    pipeline: [{ $match: { $expr: scalar("$$reference", "objectId") } }, { $project: fields }],
  } };
}

function associations() {
  return [
    lookup(Interview, "interview", "interviewRow", INTERVIEW_FIELDS),
    { $set: { interviewRow: { $first: "$interviewRow" } } },
    lookup(User, "interviewRow.user", "owner", { _id: 1, name: 1, email: 1, ...ACCOUNT_STATE_PROJECTION }),
  ];
}

function serializeQuestion(row) {
  const order = readBsonNumber(row.order);
  const interview = row.interviewRow;
  return {
    id: id(row._id), questionText: text(row.questionText), category: text(row.category),
    difficulty: DIFFICULTIES.includes(row.difficulty) ? row.difficulty : null,
    order: Number.isFinite(order) && order >= 0 ? order : null, createdAt: timestamp(row.createdAt),
    interview: interview ? {
      id: id(interview._id), title: text(interview.title), category: text(interview.category),
      difficulty: DIFFICULTIES.includes(interview.difficulty) ? interview.difficulty : null,
      createdAt: timestamp(interview.createdAt),
    } : null,
    owner: ownerSummary(row.owner[0]),
  };
}

const run = (pipeline) => Question.aggregate(pipeline).option(QUERY_OPTIONS).exec();

export async function getAdminQuestions({ page, limit, search, category, difficulty, interviewId, sortBy, sortOrder }) {
  const match = {};
  const types = [scalar("$_id", "objectId")];
  if (search) {
    match.questionText = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    types.push(scalar("$questionText", "string"));
  }
  if (category) {
    match.category = category;
    types.push(scalar("$category", "string"));
  }
  if (difficulty) {
    match.difficulty = difficulty;
    types.push(scalar("$difficulty", "string"));
  }
  if (interviewId) {
    match.interview = new mongoose.Types.ObjectId(interviewId);
    types.push(scalar("$interview", "objectId"));
  }
  match.$expr = { $and: types };
  const direction = sortOrder === "asc" ? 1 : -1;
  const rows = await run([
    { $match: match },
    { $sort: { [sortBy]: direction, _id: direction } },
    { $project: { _id: 1 } },
    { $facet: {
      total: [{ $count: "records" }],
      page: [{ $skip: (page - 1) * limit }, { $limit: limit }],
    } },
    // Recover the payload after pagination to keep the facet document small.
    { $unwind: { path: "$page", includeArrayIndex: "position", preserveNullAndEmptyArrays: true } },
    { $sort: { position: 1 } },
    { $lookup: {
      from: Question.collection.name, localField: "page._id", foreignField: "_id", as: "question",
      pipeline: [{ $project: QUESTION_FIELDS }, ...associations()],
    } },
  ]);
  const totalRecords = readBsonNumber(rows[0]?.total[0]?.records ?? 0);
  return {
    questions: rows.flatMap((row) => row.question.map(serializeQuestion)),
    pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) },
  };
}

export async function getAdminQuestionDetails(questionId) {
  const [row] = await run([{ $match: { _id: questionId } }, { $project: QUESTION_FIELDS }, ...associations()]);
  return row ? { question: serializeQuestion(row) } : null;
}
