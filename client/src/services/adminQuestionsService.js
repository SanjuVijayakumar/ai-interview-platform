import { AuthenticatedRequestError } from "./authenticatedRequest.js";
import { isAdministratorCapability } from "./adminReadCapability.js";
import {
  hasFields, INTERVIEW_DIFFICULTIES, isAdminInterviewId, nullableDifficulty, nullableText, owner,
  paged, paginationOptions, read, timestamp, urlFor, validInterviewFilterText, validateOptions,
} from "./adminInterviewsService.js";

const ROOT = "http://localhost:5000/api/admin/questions";
const REQUEST_OPTIONS = ["capability", "signal"];
export const QUESTION_SORT_FIELDS = ["questionText", "createdAt", "difficulty"];
export const QUESTION_QUERY_FIELDS = ["page", "limit", "search", "category", "difficulty", "interviewId", "sortBy", "sortOrder"];

function requireAdministrator({ capability }) {
  if (capability == null) throw new AuthenticatedRequestError("missing-capability");
  if (!isAdministratorCapability(capability)) throw new AuthenticatedRequestError("invalid-capability");
}

const validId = (value) => isAdminInterviewId(value) && value === value.toLowerCase();

function question(row) {
  if (!hasFields(row, ["id", "questionText", "category", "difficulty", "order", "createdAt", "interview", "owner"])) return false;
  const { interview } = row;
  const validInterview = interview === null
    ? row.owner === null
    : hasFields(interview, ["id", "title", "category", "difficulty", "createdAt"]) &&
      validId(interview.id) && nullableText(interview.title) && nullableText(interview.category) &&
      nullableDifficulty(interview.difficulty) && timestamp(interview.createdAt);
  return validId(row.id) && nullableText(row.questionText) && nullableText(row.category) &&
    nullableDifficulty(row.difficulty) && timestamp(row.createdAt) &&
    (row.order === null || (Number.isFinite(row.order) && row.order >= 0)) && validInterview && owner(row.owner);
}

export function validateQuestionQuery(options) {
  const { page, limit } = paginationOptions(options);
  const { search, category, difficulty, interviewId, sortBy, sortOrder } = options;
  if ((search !== undefined && !validInterviewFilterText(search)) ||
      (category !== undefined && (!validInterviewFilterText(category) || !category.trim())) ||
      (difficulty !== undefined && !INTERVIEW_DIFFICULTIES.includes(difficulty)) ||
      (interviewId !== undefined && !isAdminInterviewId(interviewId)) ||
      (sortBy !== undefined && !QUESTION_SORT_FIELDS.includes(sortBy)) ||
      (sortOrder !== undefined && !["asc", "desc"].includes(sortOrder))) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }
  return { page, limit };
}

export async function getAdminQuestions(input) {
  const options = validateOptions(input, [...REQUEST_OPTIONS, ...QUESTION_QUERY_FIELDS]);
  requireAdministrator(options);
  const { page, limit } = validateQuestionQuery(options);
  const { search, category, difficulty, interviewId, sortBy, sortOrder } = options;
  const path = urlFor(ROOT, { page: options.page, limit: options.limit, search: search?.trim() || undefined,
    category: category?.trim(), difficulty, interviewId: interviewId?.toLowerCase(), sortBy, sortOrder });
  return read(path, options, (data) => paged(data, "questions", (row) =>
    question(row) &&
    (category === undefined || row.category === category.trim()) &&
    (difficulty === undefined || row.difficulty === difficulty) &&
    (interviewId === undefined || row.interview === null || row.interview.id === interviewId.toLowerCase()), page, limit) &&
    data.questions.length === Math.min(limit, Math.max(0, data.pagination.totalRecords - (page - 1) * limit)) &&
    new Set(data.questions.map((row) => row.id)).size === data.questions.length);
}

export async function getAdminQuestionDetails(questionId, input) {
  const options = validateOptions(input, REQUEST_OPTIONS);
  requireAdministrator(options);
  if (!isAdminInterviewId(questionId)) throw new AuthenticatedRequestError("invalid-request-options");
  const id = questionId.toLowerCase();
  return read(ROOT + "/" + id, options, (data) => hasFields(data, ["question"]) && question(data.question) && data.question.id === id);
}
