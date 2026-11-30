import mongoose from "mongoose";
import User from "../models/User.js";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import { accountManagementEnabled } from "../config/accountStatusRelease.js";
import { readBsonNumber } from "../utils/accountState.js";
import { ACCOUNT_STATE_PROJECTION, serializeAccountState } from "../utils/adminAccountState.js";

const MODELS = { User, Interview, InterviewResult };
const QUERY_OPTIONS = { maxTimeMS: 3_000, collation: { locale: "simple" } };
const PROFILE_FIELDS = { _id: 1, name: 1, email: 1, role: 1, createdAt: 1, skills: 1, experience: 1, targetRole: 1, ...ACCOUNT_STATE_PROJECTION };
const HISTORY_FIELDS = { _id: 1, title: 1, category: 1, difficulty: 1, createdAt: 1 };
const EVALUATION_STATUSES = ["not-requested", "pending", "completed", "failed", "unknown"];
const DIFFICULTIES = new Set(["Beginner", "Intermediate", "Advanced"]);

export function parseAdminUserHistoryQuery(rawQuery) {
  const options = { page: 1, limit: 25 };
  const seen = new Set();
  for (const [key, value] of new URLSearchParams(`?${rawQuery}`)) {
    if (!Object.hasOwn(options, key) || seen.has(key) || !/^[0-9]+$/.test(value)) return null;
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < 1) return null;
    options[key] = number;
    seen.add(key);
  }
  const { page, limit } = options;
  return limit <= 100 && page - 1 <= Math.floor(10_000 / limit) ? options : null;
}

const objectId = (value) => value instanceof mongoose.Types.ObjectId ? value.toHexString() : null;
const textField = (value) => typeof value === "string" && value.trim() ? value : null;
const timestamp = (value) => value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null;
const bsonType = (field, type) => ({ $eq: [{ $type: field }, type] });
const statusIs = (status) => ({ $eq: ["$status", status] });
const countIf = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });

function ownedBy(userId) {
  return { user: userId, $expr: bsonType("$user", "objectId") };
}

function serializeProfile(user) {
  const experience = readBsonNumber(user.experience);
  return {
    id: objectId(user._id),
    name: textField(user.name),
    email: typeof user.email === "string" && /^[^\s@]+@[^\s@]+$/.test(user.email) ? user.email : null,
    role: user.role === "admin" || user.role === "user" ? user.role : null,
    ...serializeAccountState(user),
    createdAt: timestamp(user.createdAt),
    skills: Array.isArray(user.skills) && user.skills.every((skill) => typeof skill === "string") ? user.skills : null,
    experience: Number.isFinite(experience) && experience >= 0 ? experience : null,
    targetRole: typeof user.targetRole === "string" ? user.targetRole : null,
  };
}

function overviewPipeline(userId, interviewsCollection) {
  const evaluationStatus = { $ifNull: ["$evaluationStatus", "not-requested"] };
  const scored = { $and: [
    statusIs("completed"), { $eq: [evaluationStatus, "completed"] },
    { $isNumber: "$overallScore" },
    { $gte: ["$overallScore", 0] }, { $lte: ["$overallScore", 100] },
  ] };
  const evaluationCounts = Object.fromEntries(EVALUATION_STATUSES.map((key) => {
    const matches = key === "unknown"
      ? { $not: [{ $in: [evaluationStatus, EVALUATION_STATUSES.slice(0, -1)] }] }
      : { $eq: [evaluationStatus, key] };
    return [`evaluation_${key}`, countIf({ $and: [statusIs("completed"), matches] })];
  }));
  const totals = Object.fromEntries([
    "attemptTotal", "completed", "inProgress", "scoredAttempts", "scoreSum", ...Object.keys(evaluationCounts),
  ].map((key) => [key, { $sum: `$${key}` }]));

  return [
    { $match: { ...ownedBy(userId), $expr: { $and: [bsonType("$user", "objectId"), bsonType("$interview", "objectId")] } } },
    { $project: { _id: 0, interview: 1, status: 1, evaluationStatus: 1, overallScore: 1 } },
    { $group: {
      _id: "$interview",
      attemptTotal: { $sum: 1 },
      completed: countIf(statusIs("completed")),
      inProgress: countIf(statusIs("in-progress")),
      scoredAttempts: countIf(scored),
      scoreSum: { $sum: { $cond: [scored, { $toDouble: "$overallScore" }, 0] } },
      ...evaluationCounts,
    } },
    { $lookup: {
      from: interviewsCollection, localField: "_id", foreignField: "_id", as: "parent",
      pipeline: [{ $project: { _id: 0, user: 1 } }],
    } },
    { $unwind: { path: "$parent", preserveNullAndEmptyArrays: true } },
    { $match: { $or: [{ parent: { $exists: false } }, {
      "parent.user": userId, $expr: bsonType("$parent.user", "objectId"),
    }] } },
    { $unset: "parent" },
    // Count current interviews independently of attempts, then combine once per interview.
    { $unionWith: { coll: interviewsCollection, pipeline: [
      { $match: ownedBy(userId) },
      { $project: { ownedInterview: { $literal: 1 } } },
    ] } },
    { $group: { _id: "$_id", ownedInterview: { $sum: "$ownedInterview" }, ...totals } },
    { $group: {
      _id: null,
      interviewTotal: { $sum: "$ownedInterview" },
      completedInterviews: countIf({ $and: [{ $eq: ["$ownedInterview", 1] }, { $gt: ["$completed", 0] }] }),
      ...totals,
    } },
  ];
}

export async function getAdminUserDetails(userId, _options, models = MODELS) {
  const user = await models.User.findById(userId, PROFILE_FIELDS, { ...QUERY_OPTIONS, promoteValues: false }).lean().exec();
  if (!user) return null;

  const [summary = {}] = await models.InterviewResult.aggregate(
    overviewPipeline(userId, models.Interview.collection.name),
  ).option(QUERY_OPTIONS).exec();
  const { interviewTotal = 0, completedInterviews = 0, attemptTotal = 0,
    completed = 0, inProgress = 0, scoredAttempts = 0, scoreSum = 0 } = summary;
  return {
    user: serializeProfile(user),
    accountManagementAvailable: accountManagementEnabled(),
    interviews: { total: interviewTotal, completed: completedInterviews, pending: interviewTotal - completedInterviews },
    attempts: { total: attemptTotal, completed, inProgress, unknownStatus: attemptTotal - completed - inProgress },
    evaluations: {
      status: Object.fromEntries(EVALUATION_STATUSES.map((key) => [key, summary[`evaluation_${key}`] ?? 0])),
      averageScore: scoredAttempts ? Math.round((scoreSum / scoredAttempts) * 10) / 10 : null,
      scoredAttempts,
    },
  };
}

export async function getAdminUserInterviews(userId, { page, limit }, models = MODELS) {
  const user = await models.User.findById(userId, { _id: 1 }, QUERY_OPTIONS).lean().exec();
  if (!user) return null;

  const owner = ownedBy(userId);
  const [totalRecords, rows] = await Promise.all([
    models.Interview.countDocuments(owner, QUERY_OPTIONS).exec(),
    models.Interview.find(owner, HISTORY_FIELDS, QUERY_OPTIONS)
      .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean().exec(),
  ]);
  const interviewIds = rows.filter((row) => row._id instanceof mongoose.Types.ObjectId).map((row) => row._id);
  const attemptCounts = interviewIds.length ? await models.InterviewResult.aggregate([
    { $match: {
      user: userId, interview: { $in: interviewIds },
      $expr: { $and: [bsonType("$user", "objectId"), bsonType("$interview", "objectId")] },
    } },
    { $project: { _id: 0, interview: 1, status: 1 } },
    { $group: {
      _id: "$interview", attemptCount: { $sum: 1 },
      completed: countIf(statusIs("completed")), inProgress: countIf(statusIs("in-progress")),
    } },
  ]).option(QUERY_OPTIONS).exec() : [];
  const byInterview = new Map(attemptCounts.map((item) => [objectId(item._id), item]));

  return {
    interviews: rows.map((row) => {
      const id = objectId(row._id);
      const counts = byInterview.get(id);
      return {
        id,
        title: textField(row.title),
        category: textField(row.category),
        difficulty: DIFFICULTIES.has(row.difficulty) ? row.difficulty : null,
        practiceStatus: counts?.completed ? "completed" : counts?.inProgress ? "in-progress" : "scheduled",
        createdAt: timestamp(row.createdAt),
        attemptCount: counts?.attemptCount ?? 0,
      };
    }),
    pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) },
  };
}
