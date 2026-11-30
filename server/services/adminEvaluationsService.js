import mongoose from "mongoose";
import InterviewResult from "../models/InterviewResult.js";
import Interview from "../models/Interview.js";
import User from "../models/User.js";
import { ACCOUNT_STATE_PROJECTION } from "../utils/adminAccountState.js";
import { readBsonNumber } from "../utils/accountState.js";
import { EVALUATION_STATUSES, completedAttemptExpression, eligibleScoreExpression, evaluationStatusExpression } from "../utils/adminEvaluationStats.js";
import { DIFFICULTIES, id, ownerSummary, parseQuery, text, timestamp } from "./adminInterviewsService.js";

const RATINGS = ["excellent", "strong", "developing", "needs-practice"];
const SORT_FIELDS = ["completedAt", "evaluationCompletedAt", "overallScore", "evaluationAttemptCount"];
const FILTERS = ["evaluationStatus", "performanceRating", "minScore", "maxScore", "interviewId", "userId"];
const FAILURE_CODES = [
  "configuration", "invalid_request", "rate_limited", "quota_exhausted", "timeout", "refused", "incomplete_output",
  "invalid_output", "provider_unavailable", "invalid_input", "input_too_large", "evaluation_interrupted", "evaluation_failed",
];
const DIMENSIONS = ["technicalAccuracy", "relevance", "completeness", "clarity"];
const QUERY_OPTIONS = { maxTimeMS: 3000, collation: { locale: "simple" }, promoteValues: false };
const LIST_FIELDS = {
  interview: 1, user: 1, completedAt: 1, evaluationRequestedAt: 1, evaluationCompletedAt: 1,
  evaluationModel: 1,
};
const DETAIL_FIELDS = {
  startedAt: 1, durationSeconds: 1,
  evaluationStartedAt: 1, evaluationFailedAt: 1, evaluationPromptVersion: 1, rubricVersion: 1,
};

function compareScores(left = "0", right = "100") {
  const [leftWhole, leftFraction = ""] = left.split(".");
  const [rightWhole, rightFraction = ""] = right.split(".");
  const length = Math.max(leftFraction.length, rightFraction.length);
  const a = leftFraction.padEnd(length, "0");
  const b = rightFraction.padEnd(length, "0");
  return Number(leftWhole) - Number(rightWhole) || (a === b ? 0 : a > b ? 1 : -1);
}

export function parseAdminEvaluationsQuery(rawQuery) {
  const parsed = parseQuery(rawQuery, ["page", "limit", "search", ...FILTERS, "sortBy", "sortOrder"]);
  if (!parsed) return null;
  const { params, pagination } = parsed;
  const search = params.get("search") ?? "";
  const sortBy = params.get("sortBy") ?? "completedAt";
  const sortOrder = params.get("sortOrder") ?? "desc";
  const { evaluationStatus, performanceRating, minScore, maxScore, interviewId, userId } = Object.fromEntries(params);
  if ([...search].length > 100 || !SORT_FIELDS.includes(sortBy) || !["asc", "desc"].includes(sortOrder) ||
      (evaluationStatus !== undefined && !EVALUATION_STATUSES.includes(evaluationStatus)) ||
      (performanceRating !== undefined && !RATINGS.includes(performanceRating)) ||
      [interviewId, userId].some((value) => value !== undefined && !/^[a-f\d]{24}$/i.test(value)) ||
      [minScore, maxScore].some((value) => value !== undefined && !/^\d{1,3}(?:\.\d+)?$/.test(value)) ||
      compareScores(minScore, maxScore) > 0 || compareScores(maxScore) > 0) return null;
  return { ...pagination, search: search.trim(), sortBy, sortOrder, evaluationStatus, performanceRating,
    minScore: minScore === undefined ? undefined : Number(minScore),
    maxScore: maxScore === undefined ? undefined : Number(maxScore), interviewId, userId };
}

const typeIs = (field, type) => ({ $eq: [{ $type: field }, type] });
const dateField = (field) => ({ $cond: [
  { $and: [typeIs(field, "date"), { $gte: [field, new Date(-8.64e15)] }, { $lte: [field, new Date(8.64e15)] }] },
  field, null,
] });
const asNumber = (value) => value instanceof mongoose.mongo.BSON.Decimal128 ? Number(value.toString()) : readBsonNumber(value);
const nonnegative = (value) => Number.isFinite(value) && value >= 0 ? value : null;
const integer = (value) => Number.isSafeInteger(asNumber(value)) ? nonnegative(asNumber(value)) : null;

const integerField = (field) => ({ $cond: [
  { $isNumber: field },
  { $cond: [{ $and: [{ $gte: [field, 0] }, { $lte: [field, Number.MAX_SAFE_INTEGER] },
    { $eq: [field, { $trunc: field }] }] }, { $toDouble: field }, null] },
  null,
] });

const safeWeights = { $let: {
  vars: { entries: { $cond: [typeIs("$rubricWeights", "object"), { $objectToArray: "$rubricWeights" }, []] } },
  in: { $cond: [
    { $setIsSubset: ["$$entries.k", DIMENSIONS] },
    { $arrayToObject: "$$entries" }, null,
  ] },
} };

function projection(detail) {
  const scored = { $and: [eligibleScoreExpression, typeIs("$evaluationStatus", "string")] };
  const score = { $cond: [scored, { $toDouble: "$overallScore" }, null] };
  return { $project: {
    ...LIST_FIELDS, ...(detail ? { ...DETAIL_FIELDS, rubricWeights: safeWeights, totalQuestions: integerField("$totalQuestions"),
      answeredCount: integerField("$answeredCount"), unansweredCount: integerField("$unansweredCount") } : {}),
    completedAt: dateField("$completedAt"), evaluationCompletedAt: dateField("$evaluationCompletedAt"),
    evaluationStatus: { $cond: [
      { $and: [{ $in: [{ $type: "$evaluationStatus" }, ["null", "missing", "string"]] },
        { $in: [evaluationStatusExpression, EVALUATION_STATUSES.slice(0, -1)] }] }, evaluationStatusExpression, "unknown",
    ] },
    overallScore: score,
    performanceRating: { $cond: [
      { $and: [scored, typeIs("$performanceRating", "string"), { $in: ["$performanceRating", RATINGS] }] }, "$performanceRating", null,
    ] },
    evaluationAttemptCount: integerField("$evaluationAttemptCount"),
    evaluationErrorCode: { $cond: [
      { $and: [typeIs("$evaluationErrorCode", "string"), { $in: ["$evaluationErrorCode", FAILURE_CODES] }] },
      "$evaluationErrorCode", null,
    ] },
  } };
}

// Match scalar references before the joins. Retain an existence marker for conflicting interview owners.
const interviewStages = [
  { $set: { validReferences: { $and: [typeIs("$user", "objectId"), typeIs("$interview", "objectId")] } } },
  { $set: { interviewRef: { $cond: ["$validReferences", "$interview", null] } } },
  { $lookup: {
    from: Interview.collection.name, localField: "interviewRef", foreignField: "_id", as: "interviewMatch",
    let: { owner: "$user", reference: "$interviewRef" },
    pipeline: [{ $match: { $expr: typeIs("$$reference", "objectId") } }, { $project: {
      validOwner: { $and: [typeIs("$user", "objectId"), { $eq: ["$user", "$$owner"] }] },
      title: 1, category: 1, difficulty: 1,
    } }],
  } },
  { $set: { interviewMatch: { $first: "$interviewMatch" } } },
  { $set: {
    resolvedInterview: { $cond: ["$interviewMatch.validOwner", "$interviewMatch", null] },
    ownerRef: { $cond: [
      { $and: ["$validReferences", { $ifNull: ["$interviewMatch.validOwner", true] }] }, "$user", null,
    ] },
  } },
  { $unset: ["interview", "user", "validReferences", "interviewRef", "interviewMatch"] },
];

const ownerStage = { $lookup: {
  from: User.collection.name, localField: "ownerRef", foreignField: "_id", as: "owner",
  let: { reference: "$ownerRef" },
  pipeline: [{ $match: { $expr: typeIs("$$reference", "objectId") } },
    { $project: { name: 1, email: 1, ...ACCOUNT_STATE_PROJECTION } }],
} };

function summary(row) {
  const interview = row.resolvedInterview;
  return {
    id: id(row._id),
    interview: interview ? { id: id(interview._id), title: text(interview.title), category: text(interview.category),
      difficulty: DIFFICULTIES.includes(interview.difficulty) ? interview.difficulty : null } : null,
    owner: ownerSummary(row.owner[0]),
    completedAt: timestamp(row.completedAt), evaluationStatus: row.evaluationStatus,
    overallScore: asNumber(row.overallScore), performanceRating: row.performanceRating,
    evaluationAttemptCount: integer(row.evaluationAttemptCount),
    evaluationRequestedAt: timestamp(row.evaluationRequestedAt), evaluationCompletedAt: timestamp(row.evaluationCompletedAt),
    evaluationModel: text(row.evaluationModel),
    evaluationErrorCode: row.evaluationStatus === "failed" ? row.evaluationErrorCode : null,
  };
}

function weights(value) {
  const entries = Object.entries(value ?? {}).map(([key, weight]) => [key, asNumber(weight)]);
  if (!entries.length || entries.some(([key, weight]) => !DIMENSIONS.includes(key) || !Number.isFinite(weight) || weight <= 0 || weight > 1) ||
      Math.abs(entries.reduce((sum, [, weight]) => sum + weight, 0) - 1) > 1e-8) return null;
  return Object.fromEntries(entries);
}

function completedScope(ids = {}) {
  return { $match: { status: "completed", ...ids, $expr: {
    $and: [completedAttemptExpression, typeIs("$status", "string"), typeIs("$_id", "objectId")],
  } } };
}

export function adminEvaluationsPipeline(query) {
  const { page, limit, search, sortBy, sortOrder, evaluationStatus, performanceRating, minScore, maxScore, interviewId, userId } = query;
  const ids = {};
  if (interviewId) ids.interview = new mongoose.Types.ObjectId(interviewId);
  if (userId) ids.user = new mongoose.Types.ObjectId(userId);
  const filters = {};
  if (evaluationStatus) filters.evaluationStatus = evaluationStatus;
  if (performanceRating) filters.performanceRating = performanceRating;
  if (minScore !== undefined || maxScore !== undefined) filters.overallScore = { $gte: minScore ?? 0, $lte: maxScore ?? 100 };
  const associated = Boolean(search || interviewId || userId);
  const associations = {};
  if (search) {
    associations["resolvedInterview.title"] = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    associations.$expr = typeIs("$resolvedInterview.title", "string");
  }
  if (interviewId) associations["resolvedInterview._id"] = ids.interview;
  if (userId) associations["owner._id"] = ids.user;
  const direction = sortOrder === "asc" ? 1 : -1;
  return [
    completedScope(ids), projection(false), { $match: filters },
    ...(associated ? [...interviewStages, ...(userId ? [ownerStage] : []), { $match: associations }] : []),
    { $facet: {
      total: [{ $count: "records" }],
      page: [{ $sort: { [sortBy]: direction, _id: direction } }, { $skip: (page - 1) * limit }, { $limit: limit },
        ...(!associated ? interviewStages : []), ...(!userId ? [ownerStage] : [])],
    } },
  ];
}

export async function getAdminEvaluations(query) {
  const [row] = await InterviewResult.aggregate(adminEvaluationsPipeline(query)).option(QUERY_OPTIONS).exec();
  const totalRecords = readBsonNumber(row?.total[0]?.records ?? 0);
  const { page, limit } = query;
  return { evaluations: (row?.page ?? []).map(summary), pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) } };
}

export async function getAdminEvaluationDetails(resultId) {
  const [row] = await InterviewResult.aggregate([
    completedScope({ _id: resultId }), projection(true), ...interviewStages, ownerStage,
  ]).option(QUERY_OPTIONS).exec();
  if (!row) return null;
  const totalQuestions = integer(row.totalQuestions);
  const answered = integer(row.answeredCount);
  const unanswered = integer(row.unansweredCount);
  const countsAvailable = row.evaluationStatus === "completed" && totalQuestions !== null &&
    answered !== null && unanswered !== null && answered + unanswered === totalQuestions;
  return { evaluation: {
    ...summary(row), status: "completed", startedAt: timestamp(row.startedAt),
    durationSeconds: nonnegative(asNumber(row.durationSeconds)), totalQuestions,
    answeredCount: countsAvailable ? answered : null, unansweredCount: countsAvailable ? unanswered : null,
    evaluationStartedAt: timestamp(row.evaluationStartedAt), evaluationFailedAt: timestamp(row.evaluationFailedAt),
    evaluationPromptVersion: text(row.evaluationPromptVersion), rubricVersion: text(row.rubricVersion),
    rubricWeights: weights(row.rubricWeights),
  } };
}
