import { AuthenticatedRequestError } from "./authenticatedRequest.js";
import { isAdministratorCapability } from "./adminReadCapability.js";
import { hasFields, paged, paginationOptions, read, timestamp, urlFor, validateOptions } from "./adminInterviewsService.js";

const ROOT = "http://localhost:5000/api/admin/ai-monitoring";
const DAY = 86400000;
const TYPES = ["question_generation", "answer_evaluation"];
const PROVIDERS = ["gemini", "openai", "groq"];
const OUTCOMES = ["succeeded", "failed", "cancelled", "incomplete", "in_progress"];
const INVOCATION_OUTCOMES = ["succeeded", "failed", "cancelled", "unobserved"];
const STAGES = ["configuration", "local_validation", "provider_invocation", "output_validation", "final_authorization",
  "preview_response", "result_settlement"];
const PROVIDER_ERRORS = ["configuration", "invalid_request", "rate_limited", "quota_exhausted", "provider_unavailable",
  "timeout", "refused", "incomplete_output", "invalid_output"];
const OPERATION_ERRORS = [...PROVIDER_ERRORS, "local_validation", "lost_claim", "persistence_failure", "internal_error"];
const PERSISTENCE = ["completion_confirmed", "failure_confirmed", "claim_lost", "write_unconfirmed", "not_attempted"];
const CANCELLATION = ["caller_disconnected", "authorization_lost", "lease_expired", "unknown"];
const SUMMARY_FILTERS = { operationType: TYPES, provider: [...PROVIDERS, "unresolved"] };
const HISTORY_FILTERS = { ...SUMMARY_FILTERS, outcome: OUTCOMES, terminalStage: STAGES, errorCategory: OPERATION_ERRORS };
const ROW_FIELDS = ["id", "schemaVersion", "operationType", "trigger", "startedAt", "completedAt", "durationMs", "outcome",
  "terminalStage", "errorCategory", "cancellationReason", "httpStatus", "persistenceOutcome", "provider", "configuredModel",
  "invocationCapture", "observedInvocationCount", "observedApplicationRetryCount"];
const INVOCATION_FIELDS = ["invocationOrdinal", "batchOrdinal", "applicationRetryOrdinal", "provider", "configuredModel", "startedAt",
  "durationMs", "outcome", "errorCategory", "upstreamHttpStatus", "inputTokens", "outputTokens", "totalTokens",
  "usageAvailability", "sdkRetryObservability"];
const COUNTS = ["succeeded", "failed", "cancelled", "incomplete", "inProgress"];
const USAGE = ["input", "output", "total"];

const invalid = () => new AuthenticatedRequestError("invalid-request-options");
const uuid = (value) => typeof value === "string" && value.length === 36 &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const utc = (value) => typeof value === "string" && value.length === 24 && timestamp(value);
const integer = (value, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
const optional = (value, check) => value === null || check(value);
const nullableEnum = (value, choices) => value === null || choices.includes(value);
const rate = (value, numerator, denominator) => value === (denominator ? numerator / denominator : null);
const sum = (row, keys) => keys.reduce((total, key) => total + row[key], 0);
const model = (value, provider) => value === null || (value === "GPT-OSS 20B" && provider === "groq");
const maximum = (row) => row.operationType === "question_generation" ? 3 : 5;
const durationMs = (value) => integer(value, 0, 604800000);
const httpStatus = (value) => integer(value, 100, 599);

function administrator(input, extra) {
  const options = validateOptions(input, ["capability", "signal", ...extra]);
  if (options.capability == null) throw new AuthenticatedRequestError("missing-capability");
  if (!isAdministratorCapability(options.capability)) throw new AuthenticatedRequestError("invalid-capability");
  return options;
}

function queryFor(options, filters, history) {
  const { from, to } = options;
  if ((from === undefined) !== (to === undefined) ||
      (from !== undefined && (!utc(from) || !utc(to) || from >= to || Date.parse(to) - Date.parse(from) > 31 * DAY))) throw invalid();
  const query = { from, to };
  for (const [key, values] of Object.entries(filters)) {
    if (options[key] !== undefined && !values.includes(options[key])) throw invalid();
    query[key] = options[key];
  }
  if (history) Object.assign(query, { page: options.page, limit: options.limit });
  return query;
}

function context({ coverage, window }, query) {
  if (!hasFields(coverage, ["generatedAt", "collectionStartedAt", "retentionDays", "mode", "sdkRetryCoverage"]) ||
      !utc(coverage.generatedAt) || !optional(coverage.collectionStartedAt, utc) ||
      (coverage.collectionStartedAt !== null && coverage.collectionStartedAt > coverage.generatedAt) ||
      coverage.retentionDays !== 90 || coverage.mode !== "best_effort" || coverage.sdkRetryCoverage !== "partial" ||
      !hasFields(window, ["requested", "effective"]) || !hasFields(window.requested, ["from", "to"])) return false;
  const { from, to } = window.requested;
  const { generatedAt } = coverage;
  if (!utc(from) || !utc(to) || from >= to || to > generatedAt || Date.parse(to) - Date.parse(from) > 31 * DAY) return false;
  if (query.from === undefined ? to !== generatedAt || Date.parse(to) - Date.parse(from) !== 7 * DAY :
    from !== query.from || to !== query.to) return false;
  const start = new Date(Math.max(Date.parse(from), Date.parse(generatedAt) - 90 * DAY)).toISOString();
  return start >= to ? window.effective === null :
    hasFields(window.effective, ["from", "to"]) && window.effective.from === start && window.effective.to === to;
}

function operations(row) {
  const counts = ["recorded", ...COUNTS];
  return hasFields(row, [...counts, "successRate"]) && counts.every((key) => integer(row[key])) &&
    row.recorded === sum(row, COUNTS) && rate(row.successRate, row.succeeded, row.succeeded + row.failed);
}

function duration(row, outcomes) {
  return hasFields(row, ["sampleCount", "averageMs", "p50Ms", "p95Ms"]) &&
    integer(row.sampleCount, 0, outcomes.succeeded + outcomes.failed + outcomes.cancelled) &&
    (row.sampleCount === 0 ? [row.averageMs, row.p50Ms, row.p95Ms].every((metric) => metric === null) :
      Number.isFinite(row.averageMs) && row.averageMs >= 0 && row.averageMs <= 604800000 &&
      durationMs(row.p50Ms) && durationMs(row.p95Ms) && row.p50Ms <= row.p95Ms);
}

function invocationCounts(row) {
  const counts = ["observed", ...INVOCATION_OUTCOMES, "observedApplicationRetries", "truncatedOperationCount"];
  return hasFields(row, [...counts, "observedSuccessRate", "lastObservedAt"]) && counts.every((key) => integer(row[key])) &&
    row.observed === sum(row, INVOCATION_OUTCOMES) && row.observedApplicationRetries <= row.observed &&
    rate(row.observedSuccessRate, row.succeeded, row.succeeded + row.failed) &&
    (row.observed ? utc(row.lastObservedAt) : row.lastObservedAt === null);
}

function usage(row, observed) {
  return hasFields(row, USAGE) && USAGE.every((key) => {
    const item = row[key];
    return hasFields(item, ["tokens", "knownInvocations", "coverageRate"]) && integer(item.knownInvocations, 0, observed) &&
      (item.knownInvocations ? optional(item.tokens, integer) : item.tokens === null) &&
      rate(item.coverageRate, item.knownInvocations, observed);
  });
}

function buckets(rows, key, expected, check) {
  return Array.isArray(rows) && rows.length === expected.length && rows.every((row, index) => check(row) && row[key] === expected[index]);
}

function errors(rows, key, groups, categories, total) {
  if (!Array.isArray(rows) || rows.length > groups.length * categories.length) return false;
  let previous = -1;
  return rows.every((row) => {
    if (!hasFields(row, [key, "category", "count"]) || !integer(row.count, 1, total)) return false;
    const group = groups.indexOf(row[key]);
    const category = categories.indexOf(row.category);
    const position = group * categories.length + category;
    if (group < 0 || category < 0 || position <= previous) return false;
    previous = position;
    return true;
  });
}

function summary(data, query) {
  if (!hasFields(data, ["window", "coverage", "operations", "duration", "invocations", "usage", "byOperationType", "byProvider",
    "operationErrors", "providerErrors"]) || !context(data, query)) return false;
  const { operations: counts, invocations, byOperationType } = data;
  const providers = query.provider ? PROVIDERS.filter((provider) => provider === query.provider) : PROVIDERS;
  return operations(counts) && duration(data.duration, counts) && invocationCounts(invocations) &&
    invocations.truncatedOperationCount <= counts.recorded && usage(data.usage, invocations.observed) &&
    buckets(byOperationType, "operationType", query.operationType ? [query.operationType] : TYPES, (row) =>
      hasFields(row, ["operationType", "operations", "duration"]) && operations(row.operations) && duration(row.duration, row.operations)) &&
    ["recorded", ...COUNTS].every((key) => counts[key] === byOperationType.reduce((total, row) => total + row.operations[key], 0)) &&
    buckets(data.byProvider, "provider", providers, (row) => hasFields(row, ["provider", "invocations", "usage"]) &&
      invocationCounts(row.invocations) && usage(row.usage, row.invocations.observed)) &&
    errors(data.operationErrors, "stage", STAGES, OPERATION_ERRORS, counts.failed) &&
    errors(data.providerErrors, "provider", providers, PROVIDER_ERRORS, invocations.failed);
}

function operation(row, detail = false) {
  if (!hasFields(row, detail ? [...ROW_FIELDS, "invocations"] : ROW_FIELDS) || !uuid(row.id) || row.schemaVersion !== 1 ||
      !TYPES.includes(row.operationType) || !utc(row.startedAt) || !OUTCOMES.includes(row.outcome)) return false;
  const triggers = row.operationType === "question_generation" ? ["generate"] : ["initial_claim", "explicit_retry"];
  if (!triggers.includes(row.trigger) || !optional(row.completedAt, utc) || (row.completedAt !== null && row.completedAt < row.startedAt) ||
      !optional(row.durationMs, durationMs) || !optional(row.httpStatus, httpStatus) || !nullableEnum(row.terminalStage, STAGES) ||
      !nullableEnum(row.errorCategory, OPERATION_ERRORS) || !nullableEnum(row.cancellationReason, CANCELLATION) ||
      !nullableEnum(row.persistenceOutcome, PERSISTENCE) || !nullableEnum(row.provider, PROVIDERS) ||
      !model(row.configuredModel, row.provider)) return false;
  if (["incomplete", "in_progress"].includes(row.outcome)) {
    return row.invocationCapture === "pending" && [row.completedAt, row.durationMs, row.terminalStage, row.errorCategory,
      row.cancellationReason, row.httpStatus, row.persistenceOutcome, row.observedInvocationCount,
      row.observedApplicationRetryCount].every((item) => item === null);
  }
  return ["complete", "truncated"].includes(row.invocationCapture) && integer(row.observedInvocationCount, 0, maximum(row)) &&
    integer(row.observedApplicationRetryCount, 0, row.observedInvocationCount);
}

function invocation(row, parent) {
  if (!hasFields(row, INVOCATION_FIELDS) || !PROVIDERS.includes(row.provider) || row.provider !== parent.provider ||
      !model(row.configuredModel, row.provider) || !utc(row.startedAt) || row.startedAt < parent.startedAt ||
      (parent.completedAt !== null && row.startedAt > parent.completedAt) || !integer(row.invocationOrdinal, 1, maximum(parent)) ||
      !optional(row.batchOrdinal, (value) => integer(value, 1, 5)) || !integer(row.applicationRetryOrdinal, 0, 2) ||
      !INVOCATION_OUTCOMES.includes(row.outcome) || !nullableEnum(row.errorCategory, PROVIDER_ERRORS) ||
      !optional(row.durationMs, durationMs) || !optional(row.upstreamHttpStatus, httpStatus) ||
      row.sdkRetryObservability !== (row.provider === "openai" ? "unknown" : "single_transport_configured")) return false;
  const tokens = [row.inputTokens, row.outputTokens, row.totalTokens];
  const known = tokens.filter((value) => value !== null).length;
  return tokens.every((value) => optional(value, (number) => integer(number, 0, 1000000000))) &&
    row.usageAvailability === (known === 3 ? "reported" : known ? "partial" : "unavailable");
}

function history(data, query, page, limit) {
  if (!hasFields(data, ["window", "coverage", "operations", "pagination"]) || !context(data, query)) return false;
  const { effective } = data.window;
  const matches = (row) => effective && operation(row) && row.startedAt >= effective.from && row.startedAt < effective.to &&
    Object.keys(HISTORY_FILTERS).every((key) => query[key] === undefined || row[key] ===
      (key === "provider" && query[key] === "unresolved" ? null : query[key]));
  if (!paged({ operations: data.operations, pagination: data.pagination }, "operations", matches, page, limit)) return false;
  return data.operations.length === Math.min(limit, Math.max(0, data.pagination.totalRecords - (page - 1) * limit)) &&
    new Set(data.operations.map(({ id }) => id)).size === data.operations.length &&
    data.operations.every((row, index, rows) => index === 0 || row.startedAt < rows[index - 1].startedAt ||
      (row.startedAt === rows[index - 1].startedAt && row.id < rows[index - 1].id));
}

export async function getAdminAIMonitoringSummary(input) {
  const options = administrator(input, ["from", "to", ...Object.keys(SUMMARY_FILTERS)]);
  const query = queryFor(options, SUMMARY_FILTERS, false);
  return read(urlFor(ROOT + "/summary", query), options, (data) => summary(data, query));
}

export async function getAdminAIMonitoringOperations(input) {
  const options = administrator(input, ["from", "to", ...Object.keys(HISTORY_FILTERS), "page", "limit"]);
  const { page, limit } = paginationOptions(options);
  const query = queryFor(options, HISTORY_FILTERS, true);
  return read(urlFor(ROOT + "/operations", query), options, (data) => history(data, query, page, limit));
}

export async function getAdminAIMonitoringOperationDetails(id, input) {
  const options = administrator(input, []);
  if (!uuid(id)) throw invalid();
  return read(ROOT + "/operations/" + id, options, (data) => {
    if (!hasFields(data, ["operation"]) || !operation(data.operation, true)) return false;
    const row = data.operation;
    return row.id === id && Array.isArray(row.invocations) && row.invocations.length === (row.observedInvocationCount ?? 0) &&
      row.invocations.every((entry) => invocation(entry, row)) &&
      row.invocations.filter(({ applicationRetryOrdinal }) => applicationRetryOrdinal > 0).length === (row.observedApplicationRetryCount ?? 0);
  });
}
