import { randomUUID } from "node:crypto";
import {
  AI_INVOCATION_FIELDS, AI_INVOCATION_LIMITS, AI_OPERATION_FIELDS, approvedModelLabel,
  buildAIInvocationMetadata, buildAIOperationMetadata,
} from "../../utils/aiTelemetryMetadata.js";
import { createTelemetryDiagnostics } from "./aiTelemetryDiagnostics.js";
import { createAIOperationQueue } from "./aiTelemetryQueue.js";
import { createAIOperationRepository } from "./aiTelemetryRepository.js";

const DAY_MS = 86_400_000;
const NO_INVOCATION = Object.freeze({ ordinal: null, finish: () => false });
const NO_OPERATION = Object.freeze({
  id: null, resolveProvider: () => false, startInvocation: () => NO_INVOCATION,
  finalize: () => false, dispose: () => false,
});
const read = (value, key) => value && typeof value === "object" &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value)) ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;

export function createAIOperationRecorder({
  repository = createAIOperationRepository(),
  wallClock = () => new Date(), monotonicClock = () => performance.now(), uuid = randomUUID,
  emitDiagnostic, diagnosticsIntervalMs, maxActive = 256, abandonAfterMs = 30 * 60_000, retentionMs = 90 * DAY_MS,
  queueOptions,
} = {}) {
  if (![maxActive, abandonAfterMs, retentionMs].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new TypeError("Invalid telemetry recorder configuration.");
  }
  const report = createTelemetryDiagnostics({ emit: emitDiagnostic, now: monotonicClock, intervalMs: diagnosticsIntervalMs });
  const queue = createAIOperationQueue({ ...queueOptions, repository, report });
  const active = new Map();
  let closing = false;
  const notify = (reason) => report("recorder", reason);

  function monotonicTime() {
    try {
      const value = monotonicClock();
      return Number.isFinite(value) && value >= 0 ? value : null;
    } catch { return null; }
  }

  function wallTime() {
    try {
      const value = wallClock();
      if (AI_OPERATION_FIELDS.startedAt.valid(value)) return Date.prototype.getTime.call(value);
    } catch { /* Invalid injected clocks are treated as unavailable. */ }
    return null;
  }

  function duration(since) {
    const now = monotonicTime();
    const elapsed = now === null || since === null ? null : Math.floor(now - since);
    if (AI_OPERATION_FIELDS.durationMs.valid(elapsed)) return elapsed;
    notify("invalid_metadata");
    return null;
  }

  function release(id, token) {
    if (active.get(id)?.token !== token) return false;
    active.delete(id);
    return true;
  }

  function expired(operation, now) {
    return performance.now() - operation.realStart >= abandonAfterMs ||
      (now !== null && operation.monotonicStart !== null && now - operation.monotonicStart >= abandonAfterMs);
  }

  function getActive(id, token) {
    const operation = active.get(id);
    if (operation?.token !== token) return null;
    if (!expired(operation, monotonicTime())) return operation;
    if (release(id, token)) notify("abandoned");
    return null;
  }

  function truncate(operation, invalid = true) {
    if (invalid) notify("invalid_metadata");
    if (!operation.truncated) notify("truncated_capture");
    operation.truncated = true;
    return false;
  }

  function resolveProvider(id, token, input) {
    const operation = getActive(id, token);
    if (!operation || operation.truncated) return false;
    try {
      const provider = read(input, "provider");
      if (!AI_INVOCATION_FIELDS.provider.valid(provider)) return truncate(operation);
      const configuredIdentifier = read(input, "configuredModel");
      const model = approvedModelLabel(provider, configuredIdentifier) === null ? null : configuredIdentifier;
      if (operation.provider !== null) {
        return operation.provider === provider && operation.model === model ? true : truncate(operation);
      }
      operation.provider = provider;
      operation.model = model;
      return true;
    } catch { return truncate(operation); }
  }

  function startInvocation(id, token, input) {
    const operation = getActive(id, token);
    if (!operation || operation.truncated) return NO_INVOCATION;
    const ordinal = operation.entries.length + 1;
    if (ordinal > AI_INVOCATION_LIMITS[operation.start.operationType]) {
      truncate(operation, false);
      return NO_INVOCATION;
    }
    try {
      const evaluation = operation.start.operationType === "answer_evaluation";
      const batchOrdinal = read(input, "batchOrdinal") ?? null;
      const applicationRetryOrdinal = read(input, "applicationRetryOrdinal") ?? 0;
      const previous = operation.entries.at(-1);
      if (operation.provider === null || operation.pending ||
          batchOrdinal !== (evaluation ? ordinal : null) || applicationRetryOrdinal !== (evaluation ? 0 : ordinal - 1) ||
          (!evaluation && ordinal > 1 && (operation.provider !== "gemini" || previous?.outcome !== "failed"))) {
        truncate(operation);
        return NO_INVOCATION;
      }
      const time = wallTime();
      if (time === null) {
        truncate(operation);
        return NO_INVOCATION;
      }
      const dispatchToken = Symbol();
      const startedAt = new Date(Math.max(time, operation.start.startedAt.getTime(), previous?.startedAt.getTime() ?? time));
      operation.pending = {
        token: dispatchToken, monotonicStart: monotonicTime(),
        fields: { invocationOrdinal: ordinal, batchOrdinal, applicationRetryOrdinal, startedAt,
          provider: operation.provider, configuredModel: operation.model,
          sdkRetryObservability: operation.provider === "openai" ? "unknown" : "single_transport_configured" },
      };
      return Object.freeze({ ordinal, finish: (result) => finishInvocation(id, token, dispatchToken, result) });
    } catch {
      truncate(operation);
      return NO_INVOCATION;
    }
  }

  function finishInvocation(id, token, dispatchToken, input) {
    const operation = getActive(id, token);
    if (!operation || operation.pending?.token !== dispatchToken) return false;
    const { fields, monotonicStart } = operation.pending;
    operation.pending = null;
    try {
      const outcome = read(input, "outcome");
      const metadata = { ...fields, outcome, durationMs: outcome === "unobserved" ? null : duration(monotonicStart) };
      for (const key of ["errorCategory", "upstreamHttpStatus", "inputTokens", "outputTokens", "totalTokens"]) {
        const value = read(input, key);
        if (value != null && !AI_INVOCATION_FIELDS[key].valid(value)) notify("invalid_metadata");
        metadata[key] = value;
      }
      const cleaned = buildAIInvocationMetadata(metadata);
      operation.entries.push({ ...cleaned, configuredModel: fields.configuredModel });
      return true;
    } catch { return truncate(operation); }
  }

  function finalize(id, token, input) {
    const operation = getActive(id, token);
    if (!operation) return false;
    release(id, token);
    try {
      const outcome = read(input, "outcome");
      if (outcome === "open" || !AI_OPERATION_FIELDS.outcome.valid(outcome)) throw new TypeError();
      const invocations = operation.entries;
      if (operation.pending) {
        if (outcome === "succeeded" || operation.truncated) truncate(operation, false);
        else invocations.push({ ...operation.pending.fields, outcome: "unobserved" });
      }
      const time = wallTime();
      if (time === null) notify("invalid_metadata");
      const startedAt = operation.start.startedAt.getTime();
      const completedAt = new Date(Math.max(time ?? startedAt, startedAt, invocations.at(-1)?.startedAt.getTime() ?? startedAt));
      const fields = { ...operation.start, completedAt, outcome, durationMs: duration(operation.monotonicStart),
        provider: operation.provider, configuredModel: operation.model, invocations,
        invocationCapture: operation.truncated ? "truncated" : "complete" };
      for (const key of ["terminalStage", "errorCategory", "cancellationReason", "httpStatus", "persistenceOutcome"]) {
        fields[key] = read(input, key);
      }
      return queue.enqueue(buildAIOperationMetadata(fields));
    } catch {
      notify("invalid_metadata");
      return false;
    }
  }

  function start(input) {
    if (closing) { notify("shutdown_drop"); return NO_OPERATION; }
    const now = monotonicTime();
    for (const [id, operation] of active) {
      if (expired(operation, now) && release(id, operation.token)) notify("abandoned");
    }
    if (active.size >= maxActive) { notify("active_capacity"); return NO_OPERATION; }
    try {
      const time = wallTime();
      if (time === null) throw new TypeError();
      const id = uuid();
      if (active.has(id)) throw new TypeError();
      const snapshot = buildAIOperationMetadata({ _id: id, startedAt: new Date(time), expiresAt: new Date(time + retentionMs),
        operationType: read(input, "operationType"), trigger: read(input, "trigger") });
      const token = Symbol();
      active.set(id, { token, start: snapshot, monotonicStart: now, realStart: performance.now(),
        entries: [], pending: null, provider: null, model: null, truncated: false });
      queue.enqueue(snapshot);
      return Object.freeze({
        id,
        resolveProvider: (metadata) => resolveProvider(id, token, metadata),
        startInvocation: (metadata) => startInvocation(id, token, metadata),
        finalize: (metadata) => finalize(id, token, metadata),
        dispose: () => release(id, token),
      });
    } catch {
      notify("invalid_metadata");
      return NO_OPERATION;
    }
  }

  function shutdown() {
    if (!closing) {
      closing = true;
      for (const _ of active) notify("shutdown_drop");
      active.clear();
    }
    return queue.shutdown();
  }

  return { start, shutdown, state: () => ({ activeOperations: active.size, ...queue.state() }) };
}
