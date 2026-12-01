import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import mongoose from "mongoose";
import { createAIOperationQueue } from "../services/aiTelemetry/aiTelemetryQueue.js";
import { createAIOperationRecorder } from "../services/aiTelemetry/aiTelemetryRecorder.js";
import { createAIOperationRepository, TelemetryWriteError } from "../services/aiTelemetry/aiTelemetryRepository.js";
import { buildAIOperationMetadata, isAIOperationSnapshot } from "../utils/aiTelemetryMetadata.js";

const idFor = (n) => "aaaaaaaa-aaaa-4aaa-8aaa-" + String(n).padStart(12, "0");
const generation = { operationType: "question_generation", trigger: "generate" };
const evaluation = { operationType: "answer_evaluation", trigger: "explicit_retry" };
const success = { outcome: "succeeded", terminalStage: "preview_response", httpStatus: 200 };
const failure = { outcome: "failed", terminalStage: "configuration", errorCategory: "configuration" };
const cancelled = { outcome: "cancelled", terminalStage: "provider_invocation", cancellationReason: "caller_disconnected" };
const settled = { outcome: "succeeded", terminalStage: "result_settlement", persistenceOutcome: "completion_confirmed" };
const marker = "SYNTHETIC_PRIVATE_CONTENT";

const snapshot = (n, terminal = false) => buildAIOperationMetadata({
  ...generation, _id: idFor(n), startedAt: new Date(100), expiresAt: new Date(1000),
  ...(terminal ? { ...failure, completedAt: new Date(200), invocationCapture: "complete" } : {}),
});

function fakeTimers() {
  let now = 0;
  let id = 0;
  const timers = new Map();
  return {
    schedule(fn, ms) { timers.set(++id, { fn, time: now + ms }); return id; },
    unschedule(key) { timers.delete(key); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].time - b[1].time)[0];
        if (!next || next[1].time > target) break;
        now = next[1].time;
        timers.delete(next[0]);
        next[1].fn();
      }
      now = target;
    },
    get size() { return timers.size; },
  };
}

function recorderHarness(options = {}) {
  let wall = 1_000;
  let elapsed = 10;
  let ids = 0;
  const records = [];
  const diagnostics = [];
  const recorder = createAIOperationRecorder({
    repository: { write(value) { records.push(value); return "written"; } },
    wallClock: () => new Date(wall), monotonicClock: () => elapsed, uuid: () => idFor(++ids),
    emitDiagnostic: (event) => diagnostics.push(event),
    ...options,
  });
  return { recorder, records, diagnostics, setTime: (time, tick) => { wall = time; elapsed = tick; }, ids: () => ids };
}

test("recorder preserves ID, expiry and zero durations, clamps backward wall time and ignores late events", async () => {
  const { recorder, records, setTime, ids } = recorderHarness();
  const operation = recorder.start(generation);
  operation.resolveProvider({ provider: "groq", configuredModel: "openai/gpt-oss-20b" });
  setTime(1_050, 10);
  const invocation = operation.startInvocation();
  assert.equal(invocation.finish({ outcome: "succeeded", inputTokens: 0, outputTokens: null }), true);
  assert.equal(invocation.finish({ outcome: "failed", errorCategory: "timeout" }), false);
  setTime(990, 10);
  assert.equal(operation.finalize(success), true);
  assert.equal(operation.finalize(failure), false);
  assert.equal(operation.resolveProvider({ provider: "openai" }), false);
  assert.equal(operation.startInvocation().ordinal, null);
  assert.equal(operation.dispose(), false);
  assert.equal(ids(), 1);
  assert.equal(recorder.state().activeOperations, 0);
  await recorder.shutdown();
  assert.deepEqual(records.map(({ _id, outcome }) => [_id, outcome]), [[operation.id, "open"], [operation.id, "succeeded"]]);
  assert.equal(records[1].completedAt.getTime(), 1050);
  assert.equal(records[0].expiresAt.getTime(), 1000 + 90 * 86_400_000);
  assert.deepEqual(records[1].expiresAt, records[0].expiresAt);
  assert.equal(records[1].durationMs, 0);
  assert.deepEqual(records[1].invocations.map(({ durationMs, inputTokens, outputTokens }) => [durationMs, inputTokens, outputTokens]),
    [[0, 0, null]]);
});

test("recorder tracks Gemini retry dispatches, unknown OpenAI retry behavior, and does not infer success", async () => {
  const { recorder, records } = recorderHarness();
  const gemini = recorder.start(generation);
  gemini.resolveProvider({ provider: "gemini", configuredModel: marker });
  gemini.startInvocation().finish({ outcome: "failed", errorCategory: "provider_unavailable", upstreamHttpStatus: 503 });
  const retry = gemini.startInvocation({ applicationRetryOrdinal: 1 });
  retry.finish({ outcome: "succeeded" });
  assert.equal(gemini.finalize({ outcome: "failed", terminalStage: "output_validation", errorCategory: "invalid_output" }), true);
  const openai = recorder.start(generation);
  openai.resolveProvider({ provider: "openai" });
  const openInvocation = openai.startInvocation();
  openai.finalize(cancelled);
  assert.equal(openInvocation.finish({ outcome: "succeeded" }), false);
  await recorder.shutdown();
  const final = records.filter((entry) => entry.outcome !== "open");
  assert.deepEqual(final.map(({ outcome }) => outcome), ["failed", "cancelled"]);
  assert.deepEqual(final[0].invocations.map(({ applicationRetryOrdinal }) => applicationRetryOrdinal), [0, 1]);
  assert.equal(final[0].configuredModel, null);
  assert.equal(final[1].invocations[0].sdkRetryObservability, "unknown");
  assert.equal(final[1].invocations[0].outcome, "unobserved");
});

test("recorder keeps the valid prefix for overflow and invalid outcomes and supports blank evaluation", async () => {
  const { recorder, records, diagnostics } = recorderHarness();
  const batch = recorder.start(evaluation);
  batch.resolveProvider({ provider: "groq", configuredModel: "openai/gpt-oss-20b" });
  for (let ordinal = 1; ordinal <= 5; ordinal++) {
    assert.equal(batch.startInvocation({ batchOrdinal: ordinal }).finish({ outcome: "succeeded" }), true);
  }
  assert.equal(batch.startInvocation({ batchOrdinal: 6 }).ordinal, null);
  batch.finalize(settled);
  recorder.start({ ...evaluation, trigger: "initial_claim" }).finalize(settled);
  const malformed = recorder.start(generation);
  malformed.resolveProvider({ provider: "gemini" });
  malformed.startInvocation().finish({ outcome: "failed", errorCategory: "timeout" });
  assert.equal(malformed.startInvocation({ applicationRetryOrdinal: 1 }).finish({ outcome: marker }), false);
  assert.equal(malformed.startInvocation({ applicationRetryOrdinal: 2 }).ordinal, null);
  malformed.finalize(cancelled);
  await recorder.shutdown();
  const final = records.filter((entry) => entry.outcome !== "open");
  assert.deepEqual(final.map(({ invocationCapture, invocations }) => [invocationCapture, invocations.length]),
    [["truncated", 5], ["complete", 0], ["truncated", 1]]);
  assert.ok(diagnostics.some(({ reason }) => reason === "truncated_capture"));
  assert.ok(diagnostics.some(({ reason }) => reason === "invalid_metadata"));
});

test("recorder limits active snapshots and releases them on disposal, expiry, invalid finalization and shutdown", async () => {
  const { recorder, ids, setTime, diagnostics } = recorderHarness({ maxActive: 1, abandonAfterMs: 5000 });
  const first = recorder.start(generation);
  assert.equal(recorder.start(generation).id, null);
  assert.equal(ids(), 1);
  assert.equal(first.dispose(), true);
  assert.equal(first.dispose(), false);
  const abandoned = recorder.start(generation);
  setTime(2000, 5010);
  const next = recorder.start(generation);
  assert.ok(next.id);
  assert.equal(abandoned.finalize(failure), false);
  assert.equal(next.finalize({ outcome: "open" }), false);
  assert.equal(recorder.state().activeOperations, 0);
  recorder.start(generation);
  const closing = recorder.shutdown();
  assert.equal(recorder.shutdown(), closing);
  assert.equal(recorder.start(generation).id, null);
  await closing;
  assert.equal(recorder.state().activeOperations, 0);
  for (const reason of ["active_capacity", "abandoned", "invalid_metadata", "shutdown_drop"]) {
    assert.ok(diagnostics.some((entry) => entry.reason === reason), reason);
  }
});

test("recorder validates clock failures and suppresses private payloads and diagnostic exceptions", async () => {
  const events = [];
  const { recorder, records, setTime } = recorderHarness({
    emitDiagnostic(event) { events.push(event); return Promise.reject(new Error(marker)); },
  });
  const operation = recorder.start({ ...generation, password: marker, userId: marker });
  operation.resolveProvider({ provider: "groq", configuredModel: marker, apiKey: marker });
  operation.startInvocation({ prompt: marker }).finish({ outcome: "succeeded", rawResponse: marker,
    inputTokens: { prompt: marker }, outputTokens: Infinity, totalTokens: 0 });
  setTime(NaN, NaN);
  operation.finalize({ ...success, candidateAnswer: marker, feedback: marker });
  assert.equal(recorder.start(generation).id, null);
  await recorder.shutdown();
  assert.doesNotMatch(JSON.stringify({ records, events }), new RegExp(marker));
  assert.equal(records[1].configuredModel, null);
  assert.equal(records[1].durationMs, null);
  assert.equal(records[1].completedAt.getTime(), 1000);
  assert.equal(records[1].invocations[0].totalTokens, 0);
  assert.deepEqual(events.map(({ reason }) => reason), ["invalid_metadata"]);
  assert.ok(records.every(isAIOperationSnapshot));
});

test("queue bounds pending and active writes and prioritizes a terminal snapshot over an older queued start", async () => {
  const gates = [];
  const calls = [];
  const reports = [];
  const queue = createAIOperationQueue({
    maxQueued: 2, maxConcurrent: 2, report: (_stage, reason) => reports.push(reason),
    repository: { write(value) {
      calls.push(value);
      const gate = Promise.withResolvers();
      gates.push(gate);
      return gate.promise;
    } },
  });
  const first = snapshot(1);
  assert.ok(queue.enqueue(first));
  assert.ok(queue.enqueue(snapshot(2)));
  first.startedAt.setTime(99999);
  await setImmediate();
  assert.deepEqual(queue.state(), { queued: 0, active: 2, closing: false });
  assert.ok(queue.enqueue(snapshot(3)));
  assert.ok(queue.enqueue(snapshot(4, true)));
  assert.equal(queue.enqueue(snapshot(5)), false);
  assert.ok(queue.enqueue(snapshot(6, true)));
  assert.equal(queue.enqueue(snapshot(7, true)), false);
  assert.equal(calls[0].startedAt.getTime(), 100);
  gates[0].resolve("written");
  gates[1].resolve("written");
  await setImmediate();
  assert.deepEqual(calls.map(({ _id }) => _id), [1, 2, 4, 6].map(idFor));
  assert.deepEqual(reports, ["queue_capacity", "queue_capacity", "queue_capacity"]);
  gates[2].resolve("written");
  gates[3].resolve("written");
  await queue.shutdown();
});

test("queue isolates synchronous and asynchronous failures and retries only settled, recognized retryable errors once", async () => {
  const attempts = new Map();
  const reports = [];
  const queue = createAIOperationQueue({ maxConcurrent: 1, report: (_stage, reason) => {
    reports.push(reason);
    throw Error(marker);
  }, repository: { write(record) {
    const n = (attempts.get(record._id) ?? 0) + 1;
    attempts.set(record._id, n);
    assert.equal(record.startedAt.getTime(), 100);
    record.startedAt.setTime(999);
    if (record._id === idFor(1)) throw new Error(marker);
    if (record._id === idFor(2)) return Promise.reject(new TelemetryWriteError("persistence_failure", true));
    return Promise.reject(new TelemetryWriteError("invalid_metadata"));
  } } });
  for (let n = 1; n <= 3; n++) queue.enqueue(snapshot(n));
  await setImmediate();
  await queue.shutdown();
  assert.deepEqual([...attempts.values()], [1, 2, 1]);
  assert.deepEqual(reports, ["persistence_failure", "persistence_failure", "persistence_failure", "invalid_metadata"]);
});

test("queue keeps concurrency occupied after write deadline until the underlying promise actually settles", async () => {
  const timers = fakeTimers();
  const gate = Promise.withResolvers();
  const signals = [];
  const reports = [];
  const queue = createAIOperationQueue({ ...timers, maxQueued: 1, maxConcurrent: 1, writeTimeoutMs: 10,
    report: (_stage, reason) => reports.push(reason), repository: { write(_record, { signal }) {
      signals.push(signal);
      return signals.length === 1 ? gate.promise : "written";
    } },
  });
  queue.enqueue(snapshot(1));
  await setImmediate();
  queue.enqueue(snapshot(2));
  timers.advance(10);
  assert.equal(signals[0].aborted, true);
  assert.equal(signals.length, 1);
  assert.equal(queue.state().active, 1);
  gate.reject(new TelemetryWriteError("persistence_failure", true));
  await setImmediate();
  assert.equal(signals.length, 2);
  assert.deepEqual(reports, ["write_deadline"]);
  await queue.shutdown();
  assert.equal(timers.size, 0);
});

test("queue shutdown discards waiting snapshots, aborts outstanding work, clears timers and never retries", async () => {
  const timers = fakeTimers();
  const gate = Promise.withResolvers();
  const signals = [];
  const reports = [];
  const queue = createAIOperationQueue({ ...timers, maxConcurrent: 1, shutdownTimeoutMs: 5,
    report: (_stage, reason) => reports.push(reason), repository: { write(_record, { signal }) {
      signals.push(signal);
      return gate.promise;
    } } });
  queue.enqueue(snapshot(1));
  await setImmediate();
  queue.enqueue(snapshot(2, true));
  const drain = queue.shutdown();
  assert.equal(queue.shutdown(), drain);
  assert.equal(queue.enqueue(snapshot(3)), false);
  timers.advance(5);
  assert.deepEqual(await drain, { queued: 0, active: 1, closing: true });
  assert.equal(timers.size, 0);
  assert.ok(signals[0].aborted);
  gate.reject(new TelemetryWriteError("persistence_failure", true));
  await setImmediate();
  assert.equal(signals.length, 1);
  assert.equal(queue.state().active, 0);
  assert.deepEqual(reports, ["shutdown_drop", "shutdown_drop", "shutdown_drop"]);
});

const duplicateKey = () => Object.assign(new Error(marker), { code: 11000 });
function mockMongo() {
  const saved = new Map();
  const calls = [];
  const mock = { exists: true, afterApply: null, beforeUpdate: null, beforeProvision: null };
  const collection = {
    async updateOne(filter, update, options) {
      calls.push({ kind: "update", filter, update, options });
      mock.beforeUpdate?.(filter, update, options);
      const current = saved.get(filter._id);
      if (current && Object.entries(filter).every(([key, value]) => isDeepStrictEqual(value, current[key]))) {
        if (update.$set) saved.set(filter._id, { ...current, ...structuredClone(update.$set) });
        mock.afterApply?.();
        return { matchedCount: 1, upsertedCount: 0 };
      }
      if (!options.upsert) return { matchedCount: 0, upsertedCount: 0 };
      if (current) throw duplicateKey();
      saved.set(filter._id, structuredClone({ ...filter, ...update.$setOnInsert, ...update.$set }));
      mock.afterApply?.();
      return { matchedCount: 0, upsertedCount: 1 };
    },
    async findOne(filter, options) {
      calls.push({ kind: "find", filter, options });
      return structuredClone(saved.get(filter._id) ?? null);
    },
  };
  const connection = { readyState: 1, db: {
    listCollections(filter, options) {
      calls.push({ kind: "provision", filter, options });
      mock.beforeProvision?.();
      return { async hasNext() { return mock.exists; } };
    },
    collection(name) { assert.equal(name, "ai_operations"); return collection; },
  } };
  return { saved, calls, connection, mock };
}

test("repository activation and provisioning gates prevent writes and validate complete snapshots first", async () => {
  const database = mockMongo();
  const disabled = createAIOperationRepository({ connection: database.connection });
  assert.equal(await disabled.write(snapshot(1)), "disabled");
  assert.deepEqual(database.calls, []);
  const repository = createAIOperationRepository({ enabled: true, connection: database.connection });
  await assert.rejects(repository.write({ ...snapshot(1, true), prompt: marker }), { reason: "invalid_metadata" });
  assert.deepEqual(database.calls, []);
  database.mock.exists = false;
  assert.equal(await repository.write(snapshot(1)), "unprovisioned");
  assert.deepEqual(database.calls.map(({ kind }) => kind), ["provision"]);
  assert.equal(mongoose.connection.readyState, 0);
});

test("repository preserves admission metadata and settles starts, terminal-first writes, duplicates and conflicts", async () => {
  const { saved, calls, connection } = mockMongo();
  const repository = createAIOperationRepository({ enabled: true, connection, now: () => 0 });
  const start = snapshot(1);
  const terminal = snapshot(1, true);
  assert.equal(await repository.write(start), "written");
  assert.equal(await repository.write(start), "duplicate");
  assert.equal(await repository.write(terminal), "written");
  assert.equal(await repository.write(terminal), "duplicate");
  assert.equal(await repository.write({ ...terminal, errorCategory: "internal_error" }), "conflict");
  assert.equal(await repository.write(start), "duplicate");
  assert.deepEqual(saved.get(start._id), terminal);
  assert.equal(await repository.write(snapshot(2, true)), "written");
  assert.equal(await repository.write(snapshot(2)), "duplicate");
  assert.deepEqual(saved.get(idFor(2)), snapshot(2, true));
  const writes = calls.filter(({ kind }) => kind === "update");
  assert.deepEqual(writes[0].filter, { _id: start._id });
  assert.deepEqual(writes[0].update, { $setOnInsert: start });
  for (const key of ["_id", "schemaVersion", "operationType", "trigger", "startedAt", "expiresAt"]) {
    assert.deepEqual(writes[2].filter[key], start[key]);
    assert.equal(Object.hasOwn(writes[2].update.$set, key), false);
  }
  assert.equal(writes[2].filter.outcome, "open");
  assert.equal(writes[2].options.timeoutMS, 250);
});

test("repository resolves concurrent starts and ambiguous writes using stable identity and one deadline", async () => {
  const { saved, calls, connection, mock } = mockMongo();
  let now = 0;
  const repository = createAIOperationRepository({ enabled: true, connection, now: () => now });
  mock.beforeProvision = () => { now += 25; };
  mock.beforeUpdate = () => {
    mock.beforeUpdate = null;
    saved.set(idFor(1), snapshot(1));
    throw duplicateKey();
  };
  assert.equal(await repository.write(snapshot(1, true)), "written");
  assert.equal(calls[1].options.timeoutMS, 225);
  assert.equal(calls[2].options.upsert, undefined);
  assert.deepEqual(saved.get(idFor(1)), snapshot(1, true));
  mock.afterApply = () => {
    mock.afterApply = null;
    throw Object.assign(new Error(marker), { name: "MongoNetworkError" });
  };
  await assert.rejects(repository.write(snapshot(2, true)), (error) => error instanceof TelemetryWriteError &&
    error.retryable && error.reason === "persistence_failure" && !error.message.includes(marker));
  assert.equal(await repository.write(snapshot(2, true)), "duplicate");
  const callsBeforeTimeout = calls.filter(({ kind }) => kind === "update").length;
  mock.beforeProvision = () => { now += 250; };
  await assert.rejects(repository.write(snapshot(3)), { reason: "write_deadline" });
  assert.equal(calls.filter(({ kind }) => kind === "update").length, callsBeforeTimeout);
});

test("repository cannot finalize an open operation with a different immutable admission envelope", async () => {
  const { saved, connection } = mockMongo();
  const repository = createAIOperationRepository({ enabled: true, connection });
  const start = snapshot(1);
  await repository.write(start);
  assert.equal(await repository.write({ ...snapshot(1, true), expiresAt: new Date(1200) }), "conflict");
  assert.deepEqual(saved.get(start._id), start);
});
