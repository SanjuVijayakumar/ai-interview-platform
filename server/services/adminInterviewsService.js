import mongoose from "mongoose";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import Question from "../models/Question.js";
import User from "../models/User.js";
import { readBsonNumber } from "../utils/accountState.js";
import { ACCOUNT_STATE_PROJECTION, serializeAccountState } from "../utils/adminAccountState.js";
import {
  EVALUATION_STATUSES, averageEvaluationScore, countIf, eligibleScoreExpression, evaluationCountFields,
} from "../utils/adminEvaluationStats.js";
import { parseAdminUserHistoryQuery } from "./adminUserDetailsService.js";

const MODELS = { Interview, InterviewResult, Question, User };
const QUERY_OPTIONS = { maxTimeMS: 3_000, collation: { locale: "simple" }, promoteValues: false };
export const DIFFICULTIES = ["Beginner", "Intermediate", "Advanced"];
const PRACTICE_STATUSES = ["scheduled", "in-progress", "completed"];
const RATINGS = ["excellent", "strong", "developing", "needs-practice"];
const INTERVIEW_FIELDS = { _id: 1, user: 1, title: 1, category: 1, difficulty: 1, createdAt: 1 };
const QUESTION_FIELDS = { _id: 1, questionText: 1, category: 1, difficulty: 1, order: 1, createdAt: 1 };
const ATTEMPT_FIELDS = {
  _id: 1, status: 1, startedAt: 1, completedAt: 1, createdAt: 1,
  durationSeconds: 1, totalQuestions: 1, evaluationStatus: 1, overallScore: 1, performanceRating: 1,
};
const PAGINATION_KEYS = ["page", "limit"];
const LIST_KEYS = [...PAGINATION_KEYS, "search", "category", "difficulty", "practiceStatus", "sortBy", "sortOrder"];
const SORT_FIELDS = ["title", "createdAt", "difficulty"];

export function parseQuery(rawQuery, keys) {
  if (rawQuery.length > 4096 || (rawQuery && rawQuery.split("&").some((pair) => !pair.includes("=")))) return null;
  // URLSearchParams decodes malformed UTF-8 with replacement characters.
  try { decodeURIComponent(rawQuery); } catch { return null; }
  const params = new Map();
  for (const [key, value] of new URLSearchParams(`?${rawQuery}`)) {
    if (!keys.includes(key) || params.has(key) || /\p{Cc}/u.test(value)) return null;
    params.set(key, value);
  }
  const pagination = parseAdminUserHistoryQuery(
    new URLSearchParams([...params].filter(([key]) => PAGINATION_KEYS.includes(key))).toString(),
  );
  return pagination ? { params, pagination } : null;
}

export function parseAdminInterviewChildQuery(rawQuery) {
  return parseQuery(rawQuery, PAGINATION_KEYS)?.pagination ?? null;
}

export function parseAdminInterviewsQuery(rawQuery) {
  const parsed = parseQuery(rawQuery, LIST_KEYS);
  if (!parsed) return null;
  const { params, pagination } = parsed;
  const rawSearch = params.get("search") ?? "";
  const rawCategory = params.get("category");
  const category = rawCategory?.trim();
  const difficulty = params.get("difficulty");
  const practiceStatus = params.get("practiceStatus");
  const sortBy = params.get("sortBy") ?? "createdAt";
  const sortOrder = params.get("sortOrder") ?? "desc";
  if ([...rawSearch].length > 100 || (rawCategory !== undefined && (!category || [...rawCategory].length > 100)) ||
      (difficulty !== undefined && !DIFFICULTIES.includes(difficulty)) ||
      (practiceStatus !== undefined && !PRACTICE_STATUSES.includes(practiceStatus)) ||
      !SORT_FIELDS.includes(sortBy) || !["asc", "desc"].includes(sortOrder)) return null;
  return { ...pagination, search: rawSearch.trim(), category, difficulty, practiceStatus, sortBy, sortOrder };
}

const bsonType = (field, type) => ({ $eq: [{ $type: field }, type] });
export const id = (value) => value instanceof mongoose.Types.ObjectId ? value.toHexString() : null;
export const text = (value) => typeof value === "string" && value.trim() ? value : null;
export const timestamp = (value) => value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : null;
const count = (value) => readBsonNumber(value ?? 0);
const pageStages = ({ page, limit }) => [{ $skip: (page - 1) * limit }, { $limit: limit }];
const run = (model, pipeline) => model.aggregate(pipeline).option(QUERY_OPTIONS).exec();

function pageMetadata({ page, limit }, totalRecords) {
  return { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) };
}

function scalarStatus(field, fallback) {
  return { $cond: [bsonType(field, "string"), field, fallback] };
}

function evaluationStatusValue() {
  return { $cond: [
    { $in: [{ $type: "$evaluationStatus" }, ["null", "missing"]] },
    "not-requested",
    scalarStatus("$evaluationStatus", "unknown"),
  ] };
}

function attemptScope(owner = "$$owner") {
  return { $and: [
    bsonType(owner, "objectId"), bsonType("$user", "objectId"), bsonType("$interview", "objectId"),
    { $eq: ["$user", owner] },
  ] };
}

function attemptSummary(models, includeEvaluation = false) {
  const completed = { $eq: ["$status", "completed"] };
  const scored = { $and: [eligibleScoreExpression, bsonType("$evaluationStatus", "string")] };
  return {
    $lookup: {
      from: models.InterviewResult.collection.name, localField: "_id", foreignField: "interview",
      let: { owner: "$user" }, as: "attemptSummary",
      pipeline: [
        { $match: { $expr: attemptScope() } },
        { $project: { _id: 0, status: scalarStatus("$status", "unknown"),
          ...(includeEvaluation ? { evaluationStatus: evaluationStatusValue(), overallScore: 1 } : {}) } },
        { $group: {
          _id: null, total: { $sum: 1 }, completed: countIf(completed),
          inProgress: countIf({ $eq: ["$status", "in-progress"] }),
          ...(includeEvaluation ? {
            ...evaluationCountFields(), scoredAttempts: countIf(scored),
            scoreSum: { $sum: { $cond: [scored, { $toDouble: "$overallScore" }, 0] } },
          } : {}),
        } },
      ],
    },
  };
}

const practiceStatusStage = {
  $set: { practiceStatus: { $switch: {
    branches: [
      { case: { $gt: [{ $ifNull: [{ $first: "$attemptSummary.completed" }, 0] }, 0] }, then: "completed" },
      { case: { $gt: [{ $ifNull: [{ $first: "$attemptSummary.inProgress" }, 0] }, 0] }, then: "in-progress" },
    ],
    default: "scheduled",
  } } },
};

function metadataLookups(models) {
  return [
    { $lookup: {
      from: models.Question.collection.name, localField: "_id", foreignField: "interview", as: "questionSummary",
      pipeline: [{ $match: { $expr: bsonType("$interview", "objectId") } }, { $count: "total" }],
    } },
    { $lookup: {
      from: models.User.collection.name, localField: "user", foreignField: "_id", let: { owner: "$user" }, as: "owner",
      pipeline: [
        { $match: { $expr: bsonType("$$owner", "objectId") } },
        { $project: { _id: 1, name: 1, email: 1, ...ACCOUNT_STATE_PROJECTION } },
      ],
    } },
  ];
}

export function ownerSummary(owner) {
  if (!owner || !id(owner._id)) return null;
  return {
    id: id(owner._id), name: text(owner.name),
    email: typeof owner.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner.email) ? owner.email : null,
    accountStatus: serializeAccountState(owner).accountStatus,
  };
}

function serializeInterview(row) {
  return {
    id: id(row._id), title: text(row.title), category: text(row.category),
    difficulty: DIFFICULTIES.includes(row.difficulty) ? row.difficulty : null,
    practiceStatus: row.practiceStatus, createdAt: timestamp(row.createdAt),
    owner: ownerSummary(row.owner[0]), questionCount: count(row.questionSummary[0]?.total),
    attemptCount: count(row.attemptSummary[0]?.total),
  };
}

export async function getAdminInterviews(query, models = MODELS) {
  const { search, category, difficulty, practiceStatus, sortBy, sortOrder } = query;
  const match = { _id: { $type: "objectId" } };
  const scalarFilters = [];
  if (search) {
    match.title = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    scalarFilters.push(bsonType("$title", "string"));
  }
  if (category) {
    match.category = category;
    scalarFilters.push(bsonType("$category", "string"));
  }
  if (difficulty) {
    match.difficulty = difficulty;
    scalarFilters.push(bsonType("$difficulty", "string"));
  }
  if (scalarFilters.length) match.$expr = { $and: scalarFilters };
  const direction = sortOrder === "asc" ? 1 : -1;
  const sort = { $sort: { [sortBy]: direction, _id: direction } };
  const stages = [{ $match: match }];
  if (!practiceStatus) stages.push(sort);
  stages.push({ $project: INTERVIEW_FIELDS });
  if (practiceStatus) {
    stages.push(attemptSummary(models), practiceStatusStage, { $match: { practiceStatus } });
  }
  const [result] = await run(models.Interview, [...stages, { $facet: {
    total: [{ $count: "records" }],
    page: [
      ...(practiceStatus ? [sort] : []), ...pageStages(query),
      ...(!practiceStatus ? [attemptSummary(models), practiceStatusStage] : []),
      ...metadataLookups(models),
    ],
  } }]);
  return {
    interviews: (result?.page ?? []).map(serializeInterview),
    pagination: pageMetadata(query, count(result?.total[0]?.records)),
  };
}

export async function getAdminInterviewDetails(interviewId, _query, models = MODELS) {
  const [row] = await run(models.Interview, [
    { $match: { _id: interviewId } }, { $project: INTERVIEW_FIELDS },
    attemptSummary(models, true), practiceStatusStage, ...metadataLookups(models),
  ]);
  if (!row) return null;
  const summary = row.attemptSummary[0] ?? {};
  const { attemptCount: total, ...interview } = serializeInterview(row);
  const completed = count(summary.completed);
  const inProgress = count(summary.inProgress);
  const scoredAttempts = count(summary.scoredAttempts);
  return {
    interview,
    attempts: { total, completed, inProgress, unknownStatus: total - completed - inProgress },
    evaluations: {
      status: Object.fromEntries(EVALUATION_STATUSES.map((key) => [key, count(summary[`evaluation_${key}`])])),
      averageScore: averageEvaluationScore(count(summary.scoreSum), scoredAttempts),
      scoredAttempts,
    },
  };
}

async function childPage(interviewId, query, { model, key, scope, stages, serialize }, models) {
  const [parent] = await run(models.Interview, [{ $match: { _id: interviewId } }, { $project: { _id: 1, user: 1 } }]);
  if (!parent) return null;
  const match = scope(parent);
  if (!match) return { [key]: [], pagination: pageMetadata(query, 0) };
  const [totals, rows] = await Promise.all([
    run(model, [{ $match: match }, { $count: "records" }]),
    run(model, [{ $match: match }, ...stages, ...pageStages(query)]),
  ]);
  return { [key]: rows.map(serialize), pagination: pageMetadata(query, count(totals[0]?.records)) };
}

export function getAdminInterviewQuestions(interviewId, query, models = MODELS) {
  return childPage(interviewId, query, {
    model: models.Question, key: "questions",
    scope: () => ({ interview: interviewId, $expr: bsonType("$interview", "objectId") }),
    stages: [
      { $project: QUESTION_FIELDS },
      { $set: { invalidOrder: { $cond: [
        { $and: [{ $isNumber: "$order" }, { $gte: ["$order", 1] }, { $lte: ["$order", Number.MAX_VALUE] }] }, 0, 1,
      ] } } },
      { $set: { order: { $cond: [{ $eq: ["$invalidOrder", 0] }, { $toDouble: "$order" }, null] } } },
      { $sort: { invalidOrder: 1, order: 1, _id: 1 } },
    ],
    serialize(row) {
      return {
        id: id(row._id), questionText: text(row.questionText), category: text(row.category),
        difficulty: DIFFICULTIES.includes(row.difficulty) ? row.difficulty : null,
        order: row.order === null ? null : readBsonNumber(row.order), createdAt: timestamp(row.createdAt),
      };
    },
  }, models);
}

export function getAdminInterviewAttempts(interviewId, query, models = MODELS) {
  return childPage(interviewId, query, {
    model: models.InterviewResult, key: "attempts",
    scope: (parent) => id(parent.user)
      ? { interview: interviewId, user: parent.user, $expr: attemptScope(parent.user) } : null,
    stages: [
      { $project: { ...ATTEMPT_FIELDS,
        status: scalarStatus("$status", "unknown"), evaluationStatus: evaluationStatusValue(),
        newest: { $cond: [bsonType("$startedAt", "date"), "$startedAt",
          { $cond: [bsonType("$createdAt", "date"), "$createdAt", null] }] },
      } },
      { $set: { score: { $cond: [eligibleScoreExpression, { $toDouble: "$overallScore" }, null] } } },
      { $sort: { newest: -1, _id: -1 } },
    ],
    serialize(row) {
      const overallScore = row.score == null ? null : readBsonNumber(row.score);
      const duration = readBsonNumber(row.durationSeconds);
      const totalQuestions = readBsonNumber(row.totalQuestions);
      return {
        id: id(row._id), status: ["completed", "in-progress"].includes(row.status) ? row.status : "unknown",
        startedAt: timestamp(row.startedAt), completedAt: timestamp(row.completedAt),
        durationSeconds: Number.isFinite(duration) && duration >= 0 ? duration : null,
        totalQuestions: Number.isSafeInteger(totalQuestions) && totalQuestions >= 0 ? totalQuestions : null,
        evaluationStatus: EVALUATION_STATUSES.includes(row.evaluationStatus) ? row.evaluationStatus : "unknown",
        overallScore,
        performanceRating: overallScore !== null && RATINGS.includes(row.performanceRating) ? row.performanceRating : null,
      };
    },
  }, models);
}
