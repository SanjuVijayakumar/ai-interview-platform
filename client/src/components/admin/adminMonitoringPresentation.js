export const MONITORING_PATH = "/admin/ai-monitoring";
export const OPERATIONS_PATH = MONITORING_PATH + "/operations";
export const DEFAULT_MONITORING_FILTERS = { range: "7", from: "", to: "", operationType: "", provider: "" };
export const OPERATION_TYPES = { question_generation: "Question generation", answer_evaluation: "Answer evaluation" };
export const PROVIDERS = { gemini: "Gemini", openai: "OpenAI", groq: "Groq", unresolved: "Unresolved" };
export const OUTCOMES = { succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled", in_progress: "In progress", incomplete: "Incomplete" };
export const OUTCOME_COLORS = { succeeded: "var(--color-success)", failed: "var(--color-error)", cancelled: "var(--color-text-muted)",
  in_progress: "var(--color-info)", incomplete: "var(--color-warning)" };
export const STAGES = ["configuration", "local_validation", "provider_invocation", "output_validation", "final_authorization",
  "preview_response", "result_settlement"];
export const ERROR_CATEGORIES = ["configuration", "invalid_request", "rate_limited", "quota_exhausted", "provider_unavailable", "timeout",
  "refused", "incomplete_output", "invalid_output", "local_validation", "lost_claim", "persistence_failure", "internal_error"];
export const stateLabel = (value) => value == null ? "Unavailable" : value[0].toUpperCase() + value.slice(1).replaceAll("_", " ");
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
export const rateLabel = (value) => value === null ? "N/A" : percent.format(value);
export const durationLabel = (value) => value === null ? "Unavailable" : value < 1000 ? decimal.format(value) + " ms"
  : value < 60000 ? decimal.format(value / 1000) + " s" : decimal.format(value / 60000) + " min";

const DAY = 86_400_000;
function utcInput(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(value + ":00.000Z");
  return Number.isFinite(+date) && date.toISOString().slice(0, 16) === value ? date : null;
}

export function monitorWindow({ range, from, to }, now = Date.now()) {
  if (range === "7") return {};
  if (range === "1" || range === "30") return { from: new Date(now - Number(range) * DAY).toISOString(), to: new Date(now).toISOString() };
  const start = utcInput(from);
  const end = utcInput(to);
  if (range !== "custom" || !start || !end || start >= end || +end > now || end - start > 31 * DAY) return null;
  return { from: start.toISOString(), to: end.toISOString() };
}

export function summaryQuery(filters) {
  return { ...monitorWindow(filters), operationType: filters.operationType || undefined, provider: filters.provider || undefined };
}
