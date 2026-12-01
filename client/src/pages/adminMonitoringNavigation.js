import {
  DEFAULT_MONITORING_FILTERS, ERROR_CATEGORIES, OPERATION_TYPES, OUTCOMES, PROVIDERS, STAGES, monitorWindow, summaryQuery,
} from "../components/admin/adminMonitoringPresentation.js";
import { maxAdminPage, PAGE_SIZES } from "./adminUserNavigation.js";

export const DEFAULT_HISTORY_FILTERS = { ...DEFAULT_MONITORING_FILTERS, outcome: "", terminalStage: "", errorCategory: "", page: 1, limit: 25 };

export function historyQuery(settings) {
  const { outcome, terminalStage, errorCategory, page, limit } = settings;
  return { ...summaryQuery(settings), outcome: outcome || undefined, terminalStage: terminalStage || undefined,
    errorCategory: errorCategory || undefined, page, limit };
}

export function restoreDashboardFilters(state, scope) {
  if (!scope || state?.monitoringScope !== scope || !state.monitoringFilters) return null;
  const { range, from, to, operationType, provider } = state.monitoringFilters;
  if (!["1", "7", "30", "custom"].includes(range) || typeof from !== "string" || typeof to !== "string" ||
      typeof operationType !== "string" || typeof provider !== "string" ||
      (operationType !== "" && !Object.hasOwn(OPERATION_TYPES, operationType)) ||
      (provider !== "" && !Object.hasOwn(PROVIDERS, provider)) || !monitorWindow({ range, from, to })) return null;
  return { ...DEFAULT_HISTORY_FILTERS, range, from, to, operationType, provider };
}

export function restoreHistoryFilters(entry, key, capability) {
  if (typeof key !== "string" || entry?.key !== key || entry.capability !== capability || !capability.isCurrent()) return null;
  const settings = entry.settings;
  if (!settings) return null;
  const restored = restoreDashboardFilters({ monitoringScope: "history", monitoringFilters: settings }, "history");
  if (!restored) return null;
  const { page, limit, outcome, terminalStage, errorCategory } = settings;
  if (!PAGE_SIZES.includes(limit) || !Number.isSafeInteger(page) || page < 1 || page > maxAdminPage(limit) ||
      typeof outcome !== "string" ||
      (outcome !== "" && !Object.hasOwn(OUTCOMES, outcome)) || !["", ...STAGES].includes(terminalStage) ||
      !["", ...ERROR_CATEGORIES].includes(errorCategory)) return null;
  return { ...restored, page, limit, outcome, terminalStage, errorCategory };
}

export const validOperationId = (value) => typeof value === "string" && value.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
