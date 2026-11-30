import { validateEvaluationQuery } from "../services/adminEvaluationsService.js";
import { PAGE_SIZES } from "./adminUserNavigation.js";

export const ADMIN_EVALUATIONS_PATH = "/admin/evaluations";
export const DEFAULT_EVALUATION_QUERY = {
  page: 1, limit: 25, search: "", evaluationStatus: undefined, performanceRating: undefined,
  minScore: undefined, maxScore: undefined, interviewId: undefined, userId: undefined,
  sortBy: "completedAt", sortOrder: "desc",
};

export function restoreEvaluationQuery(entry, key, capability) {
  if (typeof key !== "string" || entry?.key !== key || entry.capability !== capability || !capability.isCurrent()) return null;
  const query = entry.query;
  const fields = Object.keys(DEFAULT_EVALUATION_QUERY);
  if (!query || Object.keys(query).length !== fields.length || !fields.every((field) => Object.hasOwn(query, field)) ||
      !PAGE_SIZES.includes(query.limit) || !Number.isSafeInteger(query.page) ||
      typeof query.search !== "string" || query.search !== query.search.trim() || !query.sortBy || !query.sortOrder) return null;
  try { validateEvaluationQuery(query); } catch { return null; }
  return { ...query };
}
