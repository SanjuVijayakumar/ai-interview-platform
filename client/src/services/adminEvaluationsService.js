import { AuthenticatedRequestError } from "./authenticatedRequest.js";
import { isAdministratorCapability } from "./adminReadCapability.js";
import {
  hasFields, isAdminInterviewId, nullableDifficulty, nullableText, owner, paged, paginationOptions,
  read, timestamp, urlFor, validInterviewFilterText, validateOptions,
} from "./adminInterviewsService.js";

const ROOT = "http://localhost:5000/api/admin/evaluations";
const REQUEST_OPTIONS = ["capability", "signal"];
export const EVALUATION_STATUSES = ["not-requested", "pending", "completed", "failed", "unknown"];
export const RATING_LABELS = { excellent: "Excellent", strong: "Strong", developing: "Developing", "needs-practice": "Needs practice" };
export const EVALUATION_SORT_LABELS = {
  completedAt: "Interview completion date", evaluationCompletedAt: "Evaluation completion date",
  overallScore: "Overall score", evaluationAttemptCount: "Evaluation attempts",
};
export const FAILURE_LABELS = {
  configuration: "Configuration issue", invalid_request: "Provider rejected the request", rate_limited: "Rate limited",
  quota_exhausted: "Quota exhausted", timeout: "Timed out", refused: "Provider refused the request",
  incomplete_output: "Incomplete output", invalid_output: "Invalid output", provider_unavailable: "Provider unavailable",
  invalid_input: "Invalid evaluation input", input_too_large: "Evaluation input too large",
  evaluation_interrupted: "Evaluation interrupted", evaluation_failed: "Evaluation failed",
};
export const RUBRIC_LABELS = {
  technicalAccuracy: "Technical accuracy", relevance: "Relevance", completeness: "Completeness", clarity: "Clarity",
};
const QUERY_FIELDS = ["page", "limit", "search", "evaluationStatus", "performanceRating", "minScore", "maxScore",
  "interviewId", "userId", "sortBy", "sortOrder"];
const SUMMARY_FIELDS = ["id", "interview", "owner", "completedAt", "evaluationStatus", "overallScore", "performanceRating",
  "evaluationAttemptCount", "evaluationRequestedAt", "evaluationCompletedAt", "evaluationModel", "evaluationErrorCode"];
const DETAIL_FIELDS = ["status", "startedAt", "durationSeconds", "totalQuestions", "answeredCount", "unansweredCount",
  "evaluationStartedAt", "evaluationFailedAt", "evaluationPromptVersion", "rubricVersion", "rubricWeights"];

function requireAdministrator({ capability }) {
  if (capability == null) throw new AuthenticatedRequestError("missing-capability");
  if (!isAdministratorCapability(capability)) throw new AuthenticatedRequestError("invalid-capability");
}

const score = (value) => Number.isFinite(value) && value >= 0 && value <= 100;
const count = (value) => value === null || (Number.isSafeInteger(value) && value >= 0);
const validId = (value) => isAdminInterviewId(value) && value === value.toLowerCase();
const scorePattern = /^\d{1,3}(?:\.\d+)?$/;
export function evaluationScoreText(value) {
  if (value === undefined) return "";
  const [digits, exponent] = String(value).split("e-");
  return exponent ? "0." + "0".repeat(Number(exponent) - 1) + digits.replace(".", "") : digits;
}

export function parseEvaluationScore(value) {
  if (value === "") return undefined;
  const number = Number(value);
  return scorePattern.test(value) && score(number) && !/^100\.\d*[1-9]/.test(value) ? number : NaN;
}

export function validateEvaluationQuery(input) {
  const options = validateOptions(input, QUERY_FIELDS);
  const { page, limit } = paginationOptions(options);
  const { search, evaluationStatus, performanceRating, minScore, maxScore, interviewId, userId, sortBy, sortOrder } = options;
  if ((search !== undefined && !validInterviewFilterText(search)) ||
      (evaluationStatus !== undefined && !EVALUATION_STATUSES.includes(evaluationStatus)) ||
      (performanceRating !== undefined && !Object.keys(RATING_LABELS).includes(performanceRating)) ||
      [interviewId, userId].some((value) => value !== undefined && !isAdminInterviewId(value)) ||
      [minScore, maxScore].some((value) => value !== undefined && !score(value)) ||
      minScore > maxScore || (sortBy !== undefined && !Object.keys(EVALUATION_SORT_LABELS).includes(sortBy)) ||
      (sortOrder !== undefined && !["asc", "desc"].includes(sortOrder))) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }
  return { page, limit };
}

function summary(row, fields) {
  if (!hasFields(row, fields)) return false;
  const { interview, evaluationStatus, overallScore, performanceRating, evaluationErrorCode } = row;
  return validId(row.id) && owner(row.owner) && (interview === null ||
    (hasFields(interview, ["id", "title", "category", "difficulty"]) && validId(interview.id) &&
      nullableText(interview.title) && nullableText(interview.category) && nullableDifficulty(interview.difficulty))) &&
    EVALUATION_STATUSES.includes(evaluationStatus) && (overallScore === null || (evaluationStatus === "completed" && score(overallScore))) &&
    (performanceRating === null || (overallScore !== null && Object.keys(RATING_LABELS).includes(performanceRating))) &&
    (evaluationErrorCode === null || (evaluationStatus === "failed" && Object.keys(FAILURE_LABELS).includes(evaluationErrorCode))) &&
    count(row.evaluationAttemptCount) && nullableText(row.evaluationModel) &&
    [row.completedAt, row.evaluationRequestedAt, row.evaluationCompletedAt].every(timestamp);
}

function validWeights(value) {
  if (value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length > 0 && entries.every(([key, weight]) => Object.hasOwn(RUBRIC_LABELS, key) &&
    Number.isFinite(weight) && weight > 0 && weight <= 1) &&
    Math.abs(entries.reduce((sum, [, weight]) => sum + weight, 0) - 1) <= 1e-8;
}

function detail(data, id) {
  if (!hasFields(data, ["evaluation"]) || !summary(data.evaluation, [...SUMMARY_FIELDS, ...DETAIL_FIELDS])) return false;
  const row = data.evaluation;
  const { answeredCount, unansweredCount, totalQuestions, durationSeconds } = row;
  return row.id === id && row.status === "completed" &&
    [row.startedAt, row.evaluationStartedAt, row.evaluationFailedAt].every(timestamp) &&
    (durationSeconds === null || (Number.isFinite(durationSeconds) && durationSeconds >= 0)) &&
    count(totalQuestions) && count(answeredCount) && count(unansweredCount) &&
    ((answeredCount === null && unansweredCount === null) || (row.evaluationStatus === "completed" &&
      answeredCount !== null && unansweredCount !== null && answeredCount + unansweredCount === totalQuestions)) &&
    nullableText(row.evaluationPromptVersion) && nullableText(row.rubricVersion) && validWeights(row.rubricWeights);
}

export async function getAdminEvaluations(input) {
  const options = validateOptions(input, [...REQUEST_OPTIONS, ...QUERY_FIELDS]);
  requireAdministrator(options);
  const query = Object.fromEntries(QUERY_FIELDS.map((key) => [key, options[key]]));
  const { page, limit } = validateEvaluationQuery(query);
  query.search = query.search?.trim() || undefined;
  query.interviewId = query.interviewId?.toLowerCase();
  query.userId = query.userId?.toLowerCase();
  const path = urlFor(ROOT, { ...query, minScore: query.minScore === undefined ? undefined : evaluationScoreText(query.minScore),
    maxScore: query.maxScore === undefined ? undefined : evaluationScoreText(query.maxScore) });
  return read(path, options, (data) => paged(data, "evaluations", (row) =>
    summary(row, SUMMARY_FIELDS) &&
    (query.interviewId === undefined || row.interview?.id === query.interviewId) &&
    (query.userId === undefined || row.owner?.id === query.userId) &&
    (query.evaluationStatus === undefined || row.evaluationStatus === query.evaluationStatus) &&
    (query.performanceRating === undefined || row.performanceRating === query.performanceRating) &&
    (query.minScore === undefined || (row.overallScore !== null && row.overallScore >= query.minScore)) &&
    (query.maxScore === undefined || (row.overallScore !== null && row.overallScore <= query.maxScore)), page, limit) &&
    data.evaluations.length === Math.min(limit, Math.max(0, data.pagination.totalRecords - (page - 1) * limit)) &&
    new Set(data.evaluations.map((row) => row.id)).size === data.evaluations.length);
}

export async function getAdminEvaluationDetails(resultId, input) {
  const options = validateOptions(input, REQUEST_OPTIONS);
  requireAdministrator(options);
  if (!isAdminInterviewId(resultId)) throw new AuthenticatedRequestError("invalid-request-options");
  const id = resultId.toLowerCase();
  return read(ROOT + "/" + id, options, (data) => detail(data, id));
}
