import { isAdminInterviewId } from "../services/adminInterviewsService.js";
import { QUESTION_QUERY_FIELDS, validateQuestionQuery } from "../services/adminQuestionsService.js";
import { PAGE_SIZES } from "./adminUserNavigation.js";

export const ADMIN_QUESTIONS_PATH = "/admin/questions";
export const DEFAULT_QUESTION_QUERY = {
  page: 1, limit: 25, search: "", category: "", difficulty: "", interviewId: "", sortBy: "createdAt", sortOrder: "desc",
};

export function questionRequestQuery(query) {
  const { category, difficulty, interviewId } = query;
  return { ...query, category: category || undefined, difficulty: difficulty || undefined, interviewId: interviewId || undefined };
}

export function restoreQuestionQuery(entry, key, capability) {
  if (typeof key !== "string" || entry?.key !== key || entry.capability !== capability || !capability.isCurrent()) return null;
  const query = entry.query;
  if (!query || Object.keys(query).length !== QUESTION_QUERY_FIELDS.length ||
      !QUESTION_QUERY_FIELDS.every((field) => Object.hasOwn(query, field)) || !PAGE_SIZES.includes(query.limit) ||
      !Number.isSafeInteger(query.page) || typeof query.search !== "string" || query.search !== query.search.trim() ||
      typeof query.category !== "string" || query.category !== query.category.trim() ||
      !["difficulty", "interviewId", "sortBy", "sortOrder"].every((field) => typeof query[field] === "string") ||
      (query.interviewId !== "" && !isAdminInterviewId(query.interviewId))) return null;
  try { validateQuestionQuery(questionRequestQuery(query)); } catch { return null; }
  return { ...query };
}
