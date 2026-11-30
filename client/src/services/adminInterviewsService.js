import { AuthenticatedRequestError, authenticatedRequest } from "./authenticatedRequest.js";

const ROOT = "http://localhost:5000/api/admin/interviews";
export const INTERVIEW_DIFFICULTIES = ["Beginner", "Intermediate", "Advanced"];
export const INTERVIEW_PRACTICE_STATUSES = ["scheduled", "in-progress", "completed"];
export const INTERVIEW_SORT_FIELDS = ["title", "createdAt", "difficulty"];
const EVALUATION_STATES = ["not-requested", "pending", "completed", "failed", "unknown"];
const RATINGS = ["excellent", "strong", "developing", "needs-practice"];
const ATTEMPT_COUNTS = ["total", "completed", "inProgress", "unknownStatus"];
const INTERVIEW_FIELDS = ["id", "title", "category", "difficulty", "practiceStatus", "createdAt", "owner", "questionCount"];
const BASE_OPTIONS = ["capability", "signal"];
const PAGE_OPTIONS = [...BASE_OPTIONS, "page", "limit"];
const LIST_OPTIONS = [...PAGE_OPTIONS, "search", "category", "difficulty", "practiceStatus", "sortBy", "sortOrder"];

export const hasFields = (value, fields) => value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key));
export const isAdminInterviewId = (id) => typeof id === "string" && id.length === 24 && /^[a-f0-9]{24}$/i.test(id);
const nullableId = (id) => id === null || (isAdminInterviewId(id) && id === id.toLowerCase());
const count = (value) => Number.isSafeInteger(value) && value >= 0;
export const nullableText = (value) => value === null || (typeof value === "string" && Boolean(value.trim()));
export const nullableDifficulty = (value) => value === null || INTERVIEW_DIFFICULTIES.includes(value);
const score = (value) => Number.isFinite(value) && value >= 0 && value <= 100;

export function timestamp(value) {
  return value === null || (typeof value === "string" && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value);
}

export function owner(value) {
  return value === null || (hasFields(value, ["id", "name", "email", "accountStatus"]) &&
    value.id !== null && nullableId(value.id) && nullableText(value.name) &&
    (value.email === null || (typeof value.email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email))) &&
    ["active", "suspended", "unknown"].includes(value.accountStatus));
}

function interview(row, fields) {
  return hasFields(row, fields) && row.id !== null && nullableId(row.id) &&
    nullableText(row.title) && nullableText(row.category) && nullableDifficulty(row.difficulty) &&
    INTERVIEW_PRACTICE_STATUSES.includes(row.practiceStatus) &&
    timestamp(row.createdAt) && owner(row.owner) && count(row.questionCount);
}

function counts(value, keys) {
  return hasFields(value, keys) && keys.every((key) => count(value[key]));
}

function details(data, id) {
  if (!hasFields(data, ["interview", "attempts", "evaluations"])) return false;
  const { interview: row, attempts, evaluations } = data;
  if (!interview(row, INTERVIEW_FIELDS) || row.id !== id || !counts(attempts, ATTEMPT_COUNTS) ||
      attempts.total !== attempts.completed + attempts.inProgress + attempts.unknownStatus ||
      row.practiceStatus !== (attempts.completed ? "completed" : attempts.inProgress ? "in-progress" : "scheduled") ||
      !hasFields(evaluations, ["status", "averageScore", "scoredAttempts"])) return false;
  const { status, averageScore, scoredAttempts } = evaluations;
  return counts(status, EVALUATION_STATES) && Object.values(status).reduce((sum, value) => sum + value, 0) === attempts.completed &&
    count(scoredAttempts) && scoredAttempts <= status.completed && (scoredAttempts ? score(averageScore) : averageScore === null);
}

function question(row) {
  return hasFields(row, ["id", "questionText", "category", "difficulty", "order", "createdAt"]) &&
    nullableId(row.id) && nullableText(row.questionText) && nullableText(row.category) &&
    nullableDifficulty(row.difficulty) && (row.order === null || (Number.isFinite(row.order) && row.order >= 1)) &&
    timestamp(row.createdAt);
}

function attempt(row) {
  if (!hasFields(row, ["id", "status", "startedAt", "completedAt", "durationSeconds",
    "totalQuestions", "evaluationStatus", "overallScore", "performanceRating"])) return false;
  const eligible = row.status === "completed" && row.evaluationStatus === "completed";
  return nullableId(row.id) && ["completed", "in-progress", "unknown"].includes(row.status) &&
    timestamp(row.startedAt) && timestamp(row.completedAt) &&
    (row.durationSeconds === null || (Number.isFinite(row.durationSeconds) && row.durationSeconds >= 0)) &&
    (row.totalQuestions === null || count(row.totalQuestions)) &&
    EVALUATION_STATES.includes(row.evaluationStatus) &&
    (row.overallScore === null || (eligible && score(row.overallScore))) &&
    (row.performanceRating === null || (row.overallScore !== null && RATINGS.includes(row.performanceRating)));
}

export function paged(data, key, validate, page, limit) {
  if (!hasFields(data, [key, "pagination"])) return false;
  const { pagination } = data;
  // A child count and its page can see different states during a concurrent write.
  return hasFields(pagination, ["page", "limit", "totalRecords", "totalPages"]) &&
    pagination.page === page && pagination.limit === limit &&
    count(pagination.totalRecords) && pagination.totalPages === Math.ceil(pagination.totalRecords / limit) &&
    Array.isArray(data[key]) && data[key].length <= limit && data[key].every(validate);
}

export function validateOptions(input, allowed) {
  const options = input ?? {};
  if (typeof options !== "object" || Array.isArray(options) ||
      Reflect.ownKeys(options).some((key) => !allowed.includes(key))) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }
  return { ...options };
}

export function paginationOptions({ page = 1, limit = 25 }) {
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      page - 1 > Math.floor(10_000 / limit)) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }
  return { page, limit };
}

export function validInterviewFilterText(value) {
  return typeof value === "string" && [...value].length <= 100 && !/[\p{Cc}\p{Cs}]/u.test(value);
}

export function urlFor(path, query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, value);
  }
  return params.size ? `${path}?${params}` : path;
}

export async function read(path, { capability, signal }, verify) {
  const { data, status } = await authenticatedRequest(capability, path, { method: "GET", signal });
  if (status !== 200 || !hasFields(data, ["success", "data"]) || data.success !== true || !verify(data.data)) {
    throw new AuthenticatedRequestError("malformed-response", status);
  }
  return data.data;
}

export async function getAdminInterviews(input) {
  const options = validateOptions(input, LIST_OPTIONS);
  const { page, limit } = paginationOptions(options);
  const { search, category, difficulty, practiceStatus, sortBy, sortOrder } = options;
  if ((search !== undefined && !validInterviewFilterText(search)) ||
      (category !== undefined && (!validInterviewFilterText(category) || !category.trim())) ||
      (difficulty !== undefined && !INTERVIEW_DIFFICULTIES.includes(difficulty)) ||
      (practiceStatus !== undefined && !INTERVIEW_PRACTICE_STATUSES.includes(practiceStatus)) ||
      (sortBy !== undefined && !INTERVIEW_SORT_FIELDS.includes(sortBy)) ||
      (sortOrder !== undefined && !["asc", "desc"].includes(sortOrder))) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }
  const path = urlFor(ROOT, { page: options.page, limit: options.limit, search: search?.trim() || undefined,
    category: category?.trim(), difficulty, practiceStatus, sortBy, sortOrder });
  return read(path, options, (data) => paged(data, "interviews", (row) =>
    interview(row, [...INTERVIEW_FIELDS, "attemptCount"]) && count(row.attemptCount) &&
    (row.practiceStatus === "scheduled" || row.attemptCount > 0) &&
    (category === undefined || row.category === category.trim()) &&
    (difficulty === undefined || row.difficulty === difficulty) &&
    (practiceStatus === undefined || row.practiceStatus === practiceStatus), page, limit) &&
    data.interviews.length <= Math.max(0, data.pagination.totalRecords - (page - 1) * limit));
}

function interviewId(id) {
  if (!isAdminInterviewId(id)) throw new AuthenticatedRequestError("invalid-request-options");
  return id.toLowerCase();
}

export async function getAdminInterviewDetails(id, input) {
  const target = interviewId(id);
  return read(`${ROOT}/${target}`, validateOptions(input, BASE_OPTIONS), (data) => details(data, target));
}

async function getChild(id, input, section, validate) {
  const target = interviewId(id);
  const options = validateOptions(input, PAGE_OPTIONS);
  const { page, limit } = paginationOptions(options);
  const path = urlFor(`${ROOT}/${target}/${section}`, { page: options.page, limit: options.limit });
  return read(path, options, (data) => paged(data, section, validate, page, limit));
}

export const getAdminInterviewQuestions = (id, options) => getChild(id, options, "questions", question);
export const getAdminInterviewAttempts = (id, options) => getChild(id, options, "attempts", attempt);
