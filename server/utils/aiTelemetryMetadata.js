export const AI_TELEMETRY_SCHEMA_VERSION = 1;
export const AI_INVOCATION_LIMITS = Object.freeze({ question_generation: 3, answer_evaluation: 5 });

const providers = Object.freeze(["gemini", "openai", "groq"]);
// Only identifiers reviewed for telemetry belong here. Provider responses are never a registry input.
const modelLabels = Object.freeze({
  gemini: Object.freeze({}),
  openai: Object.freeze({}),
  groq: Object.freeze({ "openai/gpt-oss-20b": "GPT-OSS 20B" }),
});

const providerErrors = [
  "configuration", "invalid_request", "rate_limited", "quota_exhausted", "provider_unavailable",
  "timeout", "refused", "incomplete_output", "invalid_output",
];
const operationErrors = [...providerErrors, "local_validation", "lost_claim", "persistence_failure", "internal_error"];
const MAX_DURATION_MS = 604_800_000;
const MAX_TOKENS = 1_000_000_000;
const terminalStages = Object.freeze([
  "configuration", "local_validation", "provider_invocation", "output_validation",
  "final_authorization", "preview_response", "result_settlement",
]);

export const AI_TELEMETRY_ENUMS = Object.freeze({
  providers, terminalStages, providerErrors: Object.freeze(providerErrors), operationErrors: Object.freeze(operationErrors),
});

export function isApprovedModelLabel(provider, label) {
  return providers.includes(provider) && Object.values(modelLabels[provider]).includes(label);
}

export function approvedModelLabel(provider, configuredIdentifier) {
  if (!providers.includes(provider) || typeof configuredIdentifier !== "string" ||
      !Object.hasOwn(modelLabels[provider], configuredIdentifier)) return null;
  return modelLabels[provider][configuredIdentifier];
}

const isRecord = (value) => value !== null && typeof value === "object" &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
function isDate(value) {
  if (!(value instanceof Date)) return false;
  try { return Number.isFinite(Date.prototype.getTime.call(value)); } catch { return false; }
}
const integer = (min, max) => (value) => Number.isSafeInteger(value) && value >= min && value <= max;
const enumField = (values) => ({ type: String, valid: (value) => values.includes(value) });
const numberField = (min, max) => ({ type: Number, valid: integer(min, max) });
const dateField = { type: Date, valid: isDate };
const nullable = (field) => ({ ...field, nullable: true, default: null });
const providerField = enumField(providers);
const modelLabelField = nullable({
  type: String,
  valid: (value) => typeof value === "string" && /^[a-z0-9][a-z0-9 ._/-]{0,79}$/i.test(value) &&
    providers.some((provider) => Object.values(modelLabels[provider]).includes(value)),
});
const durationField = nullable(numberField(0, MAX_DURATION_MS));
const statusField = nullable(numberField(100, 599));
const tokenField = nullable(numberField(0, MAX_TOKENS));

export const AI_OPERATION_FIELDS = {
  _id: { type: String, valid: (value) => typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value) && value.length === 36 },
  schemaVersion: { ...numberField(AI_TELEMETRY_SCHEMA_VERSION, AI_TELEMETRY_SCHEMA_VERSION), default: AI_TELEMETRY_SCHEMA_VERSION },
  operationType: enumField(Object.keys(AI_INVOCATION_LIMITS)),
  trigger: enumField(["generate", "initial_claim", "explicit_retry"]),
  startedAt: dateField,
  completedAt: nullable(dateField),
  durationMs: durationField,
  outcome: { ...enumField(["open", "succeeded", "failed", "cancelled"]), default: "open" },
  terminalStage: nullable(enumField(terminalStages)),
  errorCategory: nullable(enumField(operationErrors)),
  cancellationReason: nullable(enumField(["caller_disconnected", "authorization_lost", "lease_expired", "unknown"])),
  httpStatus: statusField,
  persistenceOutcome: nullable(enumField(["completion_confirmed", "failure_confirmed", "claim_lost", "write_unconfirmed", "not_attempted"])),
  provider: nullable(providerField),
  configuredModel: modelLabelField,
  invocationCapture: { ...enumField(["pending", "complete", "truncated"]), default: "pending" },
  expiresAt: dateField,
};

export const AI_INVOCATION_FIELDS = {
  invocationOrdinal: numberField(1, AI_INVOCATION_LIMITS.answer_evaluation),
  batchOrdinal: nullable(numberField(1, AI_INVOCATION_LIMITS.answer_evaluation)),
  applicationRetryOrdinal: { ...numberField(0, AI_INVOCATION_LIMITS.question_generation - 1), default: 0 },
  provider: providerField,
  configuredModel: modelLabelField,
  startedAt: dateField,
  durationMs: durationField,
  outcome: enumField(["succeeded", "failed", "cancelled", "unobserved"]),
  errorCategory: nullable(enumField(providerErrors)),
  upstreamHttpStatus: statusField,
  inputTokens: tokenField,
  outputTokens: tokenField,
  totalTokens: tokenField,
  usageAvailability: { ...enumField(["reported", "partial", "unavailable"]), default: "unavailable" },
  sdkRetryObservability: enumField(["single_transport_configured", "unknown"]),
};

function readOwnValue(source, key) {
  return Object.getOwnPropertyDescriptor(source, key)?.value;
}

function cleanFields(source, fields) {
  if (!isRecord(source)) throw new TypeError("Invalid telemetry metadata object.");
  const provider = readOwnValue(source, "provider");
  return Object.fromEntries(Object.entries(fields).map(([key, rule]) => {
    const supplied = readOwnValue(source, key);
    const value = key === "configuredModel" ? approvedModelLabel(provider, supplied) :
      supplied === undefined ? rule.default : supplied;
    if (rule.valid(value)) return [key, rule.type === Date ? new Date(Date.prototype.getTime.call(value)) : value];
    if (rule.nullable) return [key, null];
    throw new TypeError("Invalid telemetry field: " + key);
  }));
}

function hasExactFields(value, fields, extras = []) {
  if (!isRecord(value)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === Object.keys(fields).length + extras.length &&
    extras.every((key) => Object.hasOwn(value, key)) &&
    Object.entries(fields).every(([key, rule]) => {
      const field = readOwnValue(value, key);
      return rule.valid(field) || (rule.nullable && field === null);
    });
}

function modelMatches(provider, label) {
  return label === null || (providers.includes(provider) && Object.values(modelLabels[provider]).includes(label));
}

function usageFor({ inputTokens, outputTokens, totalTokens }) {
  const known = [inputTokens, outputTokens, totalTokens].filter((token) => token !== null).length;
  return known === 3 ? "reported" : known > 0 ? "partial" : "unavailable";
}

function validInvocationOutcome(invocation) {
  return (invocation.outcome === "failed") === (invocation.errorCategory !== null) &&
    (invocation.outcome !== "unobserved" || invocation.durationMs === null) &&
    invocation.usageAvailability === usageFor(invocation) &&
    invocation.sdkRetryObservability === (invocation.provider === "openai" ? "unknown" : "single_transport_configured");
}

export function buildAIInvocationMetadata(input) {
  const invocation = cleanFields(input, AI_INVOCATION_FIELDS);
  if (readOwnValue(input, "usageAvailability") === undefined) invocation.usageAvailability = usageFor(invocation);
  if (!validInvocationOutcome(invocation)) throw new TypeError("Invalid telemetry invocation metadata.");
  return invocation;
}

function validInvocation(invocation, operation, index, evaluation) {
  if (!hasExactFields(invocation, AI_INVOCATION_FIELDS)) return false;
  const previous = operation.invocations[index - 1];
  return invocation.invocationOrdinal === index + 1 &&
    invocation.batchOrdinal === (evaluation ? index + 1 : null) &&
    invocation.applicationRetryOrdinal === (evaluation ? 0 : index) &&
    invocation.provider === operation.provider && invocation.configuredModel === operation.configuredModel &&
    invocation.startedAt >= (previous?.startedAt ?? operation.startedAt) &&
    invocation.startedAt <= operation.completedAt &&
    (evaluation || index === 0 || (operation.provider === "gemini" && previous.outcome === "failed")) &&
    validInvocationOutcome(invocation);
}

function validPersistence(operation, evaluation) {
  const { outcome, terminalStage, persistenceOutcome, errorCategory } = operation;
  if (!evaluation) return persistenceOutcome === null && terminalStage !== "result_settlement" &&
    !["lost_claim", "persistence_failure"].includes(errorCategory);
  if (terminalStage === "preview_response" || persistenceOutcome === null) return false;
  if (outcome === "succeeded") return terminalStage === "result_settlement" && persistenceOutcome === "completion_confirmed";
  if (persistenceOutcome === "completion_confirmed") return false;
  if (persistenceOutcome === "claim_lost" || persistenceOutcome === "write_unconfirmed") {
    return outcome === "failed" && terminalStage === "result_settlement" &&
      errorCategory === (persistenceOutcome === "claim_lost" ? "lost_claim" : "persistence_failure");
  }
  if (errorCategory === "persistence_failure") {
    return persistenceOutcome === "failure_confirmed" && terminalStage === "result_settlement";
  }
  return errorCategory !== "lost_claim";
}

/** Checks a complete persistence snapshot without coercing values or accepting extra fields. */
export function isAIOperationSnapshot(value) {
  if (!hasExactFields(value, AI_OPERATION_FIELDS, ["invocations"]) || !Array.isArray(readOwnValue(value, "invocations"))) return false;
  const { operationType, trigger, startedAt, completedAt, expiresAt, outcome, terminalStage, errorCategory,
    cancellationReason, provider, configuredModel, invocations, invocationCapture } = value;
  const evaluation = operationType === "answer_evaluation";
  if ((evaluation ? trigger === "generate" : trigger !== "generate") || expiresAt <= startedAt ||
      !modelMatches(provider, configuredModel) || invocations.length > AI_INVOCATION_LIMITS[operationType] ||
      Reflect.ownKeys(invocations).length !== invocations.length + 1) return false;
  if (outcome === "open") {
    return invocationCapture === "pending" && invocations.length === 0 &&
      [completedAt, value.durationMs, terminalStage, errorCategory, cancellationReason, value.httpStatus,
        value.persistenceOutcome, provider, configuredModel].every((field) => field === null);
  }
  if (completedAt === null || completedAt < startedAt || terminalStage === null || invocationCapture === "pending" ||
      (outcome === "failed") !== (errorCategory !== null) || (outcome === "cancelled") !== (cancellationReason !== null) ||
      (!evaluation && cancellationReason === "lease_expired") ||
      (!evaluation && outcome === "succeeded" && terminalStage !== "preview_response") ||
      !validPersistence(value, evaluation)) return false;
  const entries = Array.from({ length: invocations.length }, (_, index) => readOwnValue(invocations, index));
  if (!entries.every((invocation, index) => validInvocation(invocation, value, index, evaluation))) return false;
  if (outcome !== "succeeded" || invocationCapture === "truncated") return true;
  return evaluation ? entries.every((entry) => entry.outcome === "succeeded") : entries.at(-1)?.outcome === "succeeded";
}

/**
 * Accepts metadata-only input. Configured model identifiers are converted to approved display labels.
 * The caller creates and retains a server-generated UUID before constructing snapshots.
 */
export function buildAIOperationMetadata(input) {
  const operation = cleanFields(input, AI_OPERATION_FIELDS);
  const source = readOwnValue(input, "invocations");
  const invocations = source === undefined ? [] : source;
  if (!Array.isArray(invocations) || invocations.length > AI_INVOCATION_LIMITS[operation.operationType]) {
    throw new TypeError("Invalid telemetry invocation list.");
  }
  operation.invocations = Array.from({ length: invocations.length }, (_, index) =>
    buildAIInvocationMetadata(readOwnValue(invocations, index)));
  if (!isAIOperationSnapshot(operation)) throw new TypeError("Invalid telemetry operation snapshot.");
  return operation;
}
