import { AuthenticatedRequestError, authenticatedRequest } from "./authenticatedRequest.js";

const USERS_URL = "http://localhost:5000/api/admin/users";
const DETAIL_OPTIONS = new Set(["capability", "signal"]);
const HISTORY_OPTIONS = new Set([...DETAIL_OPTIONS, "page", "limit"]);
const USER_FIELDS = ["id", "name", "email", "role", "createdAt", "skills", "experience", "targetRole",
  "accountStatus", "accountStatusVersion", "accountStatusChangedAt"];
const INTERVIEW_COUNTS = ["total", "completed", "pending"];
const ATTEMPT_COUNTS = ["total", "completed", "inProgress", "unknownStatus"];
const EVALUATION_STATUSES = ["not-requested", "pending", "completed", "failed", "unknown"];
const HISTORY_FIELDS = ["id", "title", "category", "difficulty", "practiceStatus", "createdAt", "attemptCount"];
const DIFFICULTIES = new Set(["Beginner", "Intermediate", "Advanced"]);
const PRACTICE_STATUSES = new Set(["scheduled", "in-progress", "completed"]);

function hasFields(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

const isObjectId = (value) => typeof value === "string" && value.length === 24 && /^[0-9a-f]+$/i.test(value);
const isCanonicalId = (value) => isObjectId(value) && value === value.toLowerCase();
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isText = (value) => typeof value === "string" && value.trim() !== "";
const isNullableText = (value) => value === null || isText(value);

function isNullableTimestamp(value) {
  if (value === null) return true;
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function hasCounts(value, keys) {
  return hasFields(value, keys) && keys.every((key) => isCount(value[key]));
}

function validAccountState(user) {
  const { accountStatus, accountStatusVersion, accountStatusChangedAt } = user;
  if (accountStatus === "unknown") return accountStatusVersion === null && accountStatusChangedAt === null;
  return ["active", "suspended"].includes(accountStatus) && isCount(accountStatusVersion) &&
    (accountStatusVersion === 0
      ? accountStatus === "active" && accountStatusChangedAt === null
      : accountStatusChangedAt !== null && isNullableTimestamp(accountStatusChangedAt));
}

function isProfile(user, userId) {
  return hasFields(user, USER_FIELDS) && user.id === userId.toLowerCase() &&
    validAccountState(user) &&
    isNullableText(user.name) &&
    (user.email === null || (typeof user.email === "string" && /^[^\s@]+@[^\s@]+$/.test(user.email))) &&
    (user.role === null || user.role === "admin" || user.role === "user") &&
    isNullableTimestamp(user.createdAt) &&
    (user.skills === null || (Array.isArray(user.skills) && user.skills.every((skill) => typeof skill === "string"))) &&
    (user.experience === null || (Number.isFinite(user.experience) && user.experience >= 0)) &&
    (user.targetRole === null || typeof user.targetRole === "string");
}

function validEvaluations(evaluations, completedAttempts) {
  if (!hasFields(evaluations, ["status", "averageScore", "scoredAttempts"])) return false;
  const { status, averageScore, scoredAttempts } = evaluations;
  return hasCounts(status, EVALUATION_STATUSES) &&
    Object.values(status).reduce((sum, count) => sum + count, 0) === completedAttempts &&
    isCount(scoredAttempts) && scoredAttempts <= status.completed &&
    (scoredAttempts === 0
      ? averageScore === null
      : Number.isFinite(averageScore) && averageScore >= 0 && averageScore <= 100);
}

function validDetails(data, userId) {
  if (!hasFields(data, ["user", "interviews", "attempts", "evaluations", "accountManagementAvailable"]) ||
      typeof data.accountManagementAvailable !== "boolean") return false;
  const { user, interviews, attempts, evaluations } = data;
  return isProfile(user, userId) &&
    hasCounts(interviews, INTERVIEW_COUNTS) && interviews.completed + interviews.pending === interviews.total &&
    hasCounts(attempts, ATTEMPT_COUNTS) &&
    attempts.completed + attempts.inProgress + attempts.unknownStatus === attempts.total &&
    validEvaluations(evaluations, attempts.completed);
}

function isHistoryRow(row) {
  return hasFields(row, HISTORY_FIELDS) && (row.id === null || isCanonicalId(row.id)) &&
    isNullableText(row.title) && isNullableText(row.category) &&
    (row.difficulty === null || DIFFICULTIES.has(row.difficulty)) &&
    PRACTICE_STATUSES.has(row.practiceStatus) && isNullableTimestamp(row.createdAt) &&
    isCount(row.attemptCount);
}

function validHistory(data, page, limit) {
  if (!hasFields(data, ["interviews", "pagination"])) return false;
  const { interviews, pagination } = data;
  // Count and page queries may observe different records during concurrent writes.
  return hasFields(pagination, ["page", "limit", "totalRecords", "totalPages"]) &&
    pagination.page === page && pagination.limit === limit &&
    isCount(pagination.totalRecords) && pagination.totalPages === Math.ceil(pagination.totalRecords / limit) &&
    Array.isArray(interviews) && interviews.length <= limit && interviews.every(isHistoryRow);
}

function validateRequest(userId, options, allowedOptions) {
  if (!isObjectId(userId) || typeof options !== "object" || Array.isArray(options) ||
      Reflect.ownKeys(options).some((key) => !allowedOptions.has(key))) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }
}

async function readAdminUser(url, { capability, signal }, validate) {
  const { data, status } = await authenticatedRequest(capability, url, { method: "GET", signal });
  if (status !== 200 || !hasFields(data, ["success", "data"]) ||
      data.success !== true || !validate(data.data)) {
    throw new AuthenticatedRequestError("malformed-response", status);
  }
  return data.data;
}

/** Pass the administrator capability from ProtectedAdminBoundary or its outlet context. */
export async function getAdminUserDetails(userId, options) {
  const requestOptions = options ?? {};
  validateRequest(userId, requestOptions, DETAIL_OPTIONS);
  return readAdminUser(`${USERS_URL}/${userId}`, { ...requestOptions }, (data) => validDetails(data, userId));
}

/** Pass the administrator capability from ProtectedAdminBoundary or its outlet context. */
export async function getAdminUserInterviews(userId, options) {
  const requestOptions = options ?? {};
  validateRequest(userId, requestOptions, HISTORY_OPTIONS);
  const { capability, signal, page, limit } = { ...requestOptions };
  const requestedPage = page === undefined ? 1 : page;
  const requestedLimit = limit === undefined ? 25 : limit;
  if (!Number.isSafeInteger(requestedPage) || requestedPage < 1 ||
      !Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100 ||
      requestedPage - 1 > Math.floor(10_000 / requestedLimit)) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }

  const params = new URLSearchParams();
  if (page !== undefined) params.set("page", page);
  if (limit !== undefined) params.set("limit", limit);
  const query = params.size ? `?${params}` : "";
  return readAdminUser(`${USERS_URL}/${userId}/interviews${query}`, { capability, signal },
    (data) => validHistory(data, requestedPage, requestedLimit));
}
