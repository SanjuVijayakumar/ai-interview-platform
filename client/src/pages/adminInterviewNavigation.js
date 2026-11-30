import {
  INTERVIEW_DIFFICULTIES, INTERVIEW_PRACTICE_STATUSES, INTERVIEW_SORT_FIELDS, validInterviewFilterText,
} from "../services/adminInterviewsService.js";
import { maxAdminPage, PAGE_SIZES } from "./adminUserNavigation.js";

export const ADMIN_INTERVIEWS_PATH = "/admin/interviews";
export const DEFAULT_INTERVIEW_QUERY = {
  page: 1, limit: 25, search: "", category: "", difficulty: "", practiceStatus: "", sortBy: "createdAt", sortOrder: "desc",
};

export function restoreInterviewQuery(entry, key, capability) {
  if (typeof key !== "string" || !entry || entry.key !== key || entry.capability !== capability || !capability.isCurrent()) return null;
  const { page, limit, search, category, difficulty, practiceStatus, sortBy, sortOrder } = entry.query ?? {};
  if (!PAGE_SIZES.includes(limit) || !Number.isSafeInteger(page) || page < 1 || page > maxAdminPage(limit) ||
      !validInterviewFilterText(search) || search !== search.trim() ||
      !validInterviewFilterText(category) || category !== category.trim() ||
      !["", ...INTERVIEW_DIFFICULTIES].includes(difficulty) || !["", ...INTERVIEW_PRACTICE_STATUSES].includes(practiceStatus) ||
      !INTERVIEW_SORT_FIELDS.includes(sortBy) || !["asc", "desc"].includes(sortOrder)) return null;
  return { page, limit, search, category, difficulty, practiceStatus, sortBy, sortOrder };
}
