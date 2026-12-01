import assert from "node:assert/strict";
import test from "node:test";
import mongoose from "mongoose";
import AIOperation from "../models/AIOperation.js";
import { approvedModelLabel, buildAIOperationMetadata, isAIOperationSnapshot } from "../utils/aiTelemetryMetadata.js";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const startedAt = new Date("2026-01-01T00:00:00.000Z");
const completedAt = new Date("2026-01-01T00:00:01.000Z");
const expiresAt = new Date("2026-04-01T00:00:00.000Z");
const open = { _id: id, operationType: "question_generation", trigger: "generate", startedAt, expiresAt };
const rawModel = "openai/gpt-oss-20b";
const groq = { provider: "groq", configuredModel: rawModel };
const invocation = {
  ...groq, invocationOrdinal: 1, startedAt, outcome: "succeeded", durationMs: 0,
  sdkRetryObservability: "single_transport_configured",
};
const generation = {
  ...open, ...groq, outcome: "succeeded", terminalStage: "preview_response",
  completedAt, durationMs: 1000, httpStatus: 200, invocationCapture: "complete", invocations: [invocation],
};
const evaluation = {
  ...generation, operationType: "answer_evaluation", trigger: "explicit_retry",
  terminalStage: "result_settlement", persistenceOutcome: "completion_confirmed",
  invocations: [1, 2, 3, 4, 5].map((ordinal) => ({ ...invocation, invocationOrdinal: ordinal, batchOrdinal: ordinal })),
};
const blankEvaluation = { ...evaluation, provider: null, configuredModel: null, invocations: [] };
const failed = {
  ...open, outcome: "failed", terminalStage: "configuration", errorCategory: "configuration",
  completedAt, httpStatus: 503, invocationCapture: "complete",
};
const cancelled = {
  ...open, outcome: "cancelled", terminalStage: "final_authorization",
  cancellationReason: "authorization_lost", completedAt, invocationCapture: "complete",
};

async function validated(input) {
  const snapshot = buildAIOperationMetadata(input);
  assert.ok(isAIOperationSnapshot(snapshot));
  const doc = new AIOperation(snapshot);
  await doc.validate();
  assert.deepEqual(doc.toObject(), snapshot);
  return snapshot;
}

async function rejectDocument(input) {
  await assert.rejects(async () => new AIOperation(input).validate(),
    (error) => error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.StrictModeError);
}

test("AIOperation validates offline with explicit collection settings and a default UUID", async () => {
  assert.equal(AIOperation.modelName, "AIOperation");
  assert.equal(AIOperation.collection.name, "ai_operations");
  for (const key of ["autoCreate", "autoIndex", "versionKey"]) assert.equal(AIOperation.schema.options[key], false);
  assert.deepEqual(AIOperation.schema.indexes(), []);
  assert.equal(mongoose.connection.readyState, 0);
  const defaults = { ...open, _id: undefined };
  const doc = new AIOperation(defaults);
  await doc.validate();
  assert.match(doc._id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  const snapshot = await validated(open);
  assert.equal(snapshot.outcome, "open");
  assert.equal(snapshot.invocationCapture, "pending");
  assert.equal(snapshot.schemaVersion, 1);
});

test("validates successful, failed and cancelled generation and omits invocation subdocument IDs", async () => {
  assert.ok(!Object.hasOwn((await validated(generation)).invocations[0], "_id"));
  await validated(failed);
  await validated(cancelled);
});

test("validates five evaluation batches and successful all-blank evaluation without a provider", async () => {
  assert.equal((await validated(evaluation)).invocations.length, 5);
  assert.equal((await validated(blankEvaluation)).provider, null);
  await validated({ ...blankEvaluation, outcome: "failed", errorCategory: "persistence_failure", persistenceOutcome: "write_unconfirmed" });
  await validated({ ...blankEvaluation, outcome: "failed", errorCategory: "persistence_failure", persistenceOutcome: "failure_confirmed" });
  assert.throws(() => buildAIOperationMetadata({ ...blankEvaluation, outcome: "failed", errorCategory: "persistence_failure",
    persistenceOutcome: "failure_confirmed", terminalStage: "provider_invocation" }), /telemetry/);
  await validated({ ...blankEvaluation, outcome: "failed", errorCategory: "lost_claim", persistenceOutcome: "claim_lost" });
});

test("accepts observed Gemini application retries and truncated captures", async () => {
  const gemini = { ...invocation, provider: "gemini", configuredModel: null };
  await validated({ ...generation, provider: "gemini", configuredModel: null, invocations: [
    { ...gemini, outcome: "failed", errorCategory: "provider_unavailable", upstreamHttpStatus: 503 },
    { ...gemini, invocationOrdinal: 2, applicationRetryOrdinal: 1 },
  ] });
  await validated({ ...generation, invocationCapture: "truncated", invocations: [] });
});

test("rejects unsupported operation types, triggers, schema versions, and read-only outcome labels", async () => {
  for (const patch of [
    { operationType: "ai_chat" }, { trigger: "explicit_retry" }, { schemaVersion: 2 },
    { schemaVersion: "1" }, { outcome: "in_progress" }, { outcome: "incomplete" },
    { operationType: "answer_evaluation", trigger: "generate" },
  ]) {
    assert.throws(() => buildAIOperationMetadata({ ...open, ...patch }), /telemetry/);
    await rejectDocument({ ...open, ...patch });
  }
});

test("enforces terminal-only fields, stage, outcome categorization, and persistence combinations", async () => {
  const initial = buildAIOperationMetadata(open);
  const success = buildAIOperationMetadata(generation);
  const evaluated = buildAIOperationMetadata(blankEvaluation);
  const batched = buildAIOperationMetadata(evaluation);
  for (const input of [
    { ...initial, httpStatus: 200 }, { ...initial, provider: "groq" }, { ...initial, completedAt },
    { ...initial, invocationCapture: "complete" }, { ...success, completedAt: null },
    { ...success, terminalStage: null }, { ...success, terminalStage: "output_validation" },
    { ...success, errorCategory: "invalid_output" }, { ...success, cancellationReason: "unknown" },
    { ...success, persistenceOutcome: "completion_confirmed" }, { ...success, outcome: "failed" },
    { ...success, outcome: "cancelled" }, { ...success, outcome: "cancelled", cancellationReason: "lease_expired" },
    { ...evaluated, persistenceOutcome: null }, { ...evaluated, persistenceOutcome: "failure_confirmed" },
    { ...evaluated, terminalStage: "preview_response" }, { ...evaluated, outcome: "failed", errorCategory: "lost_claim" },
    { ...evaluated, outcome: "failed", errorCategory: "timeout", persistenceOutcome: "write_unconfirmed" },
    { ...success, invocations: [{ ...success.invocations[0], outcome: "failed", errorCategory: "timeout" }] },
    { ...batched, invocations: [{ ...batched.invocations[0], outcome: "failed", errorCategory: "timeout" }] },
  ]) {
    assert.equal(isAIOperationSnapshot(input), false);
    await rejectDocument(input);
  }
});

test("validates UUID v4 and Date instances without coercion or reversed lifecycles", async () => {
  for (const patch of [
    { _id: "invalid" }, { _id: id.toUpperCase() }, { _id: id.replace("-4", "-7") }, { _id: id + "\n" },
    { startedAt: startedAt.toISOString() }, { startedAt: new Date(NaN) }, { expiresAt: startedAt },
  ]) {
    assert.throws(() => buildAIOperationMetadata({ ...open, ...patch }), /telemetry/);
    await rejectDocument({ ...open, ...patch });
  }
  await rejectDocument({ ...buildAIOperationMetadata(failed), completedAt: new Date(startedAt.getTime() - 1) });
});

test("rejects unsafe and invalid numerics in the schema and nulls optional invalid inputs in the builder", async () => {
  const clean = buildAIOperationMetadata(generation);
  for (const value of [-1, 0.4, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "1000", true, {}]) {
    await rejectDocument({ ...clean, durationMs: value });
    assert.equal(buildAIOperationMetadata({ ...generation, durationMs: value }).durationMs, null);
  }
  await rejectDocument({ ...clean, httpStatus: 600 });
  await rejectDocument({ ...clean, durationMs: 604_800_001 });
  await rejectDocument({ ...clean, invocations: [{ ...clean.invocations[0], inputTokens: 1_000_000_001 }] });
  assert.throws(() => buildAIOperationMetadata({ ...generation, invocations: [{ ...invocation, invocationOrdinal: 1.5 }] }), /telemetry/);
});

test("enforces invocation limits, ordinals, batch rules and timestamps", async () => {
  const clean = buildAIOperationMetadata(generation);
  const evaluated = buildAIOperationMetadata(evaluation);
  for (const data of [
    { ...clean, invocations: Array(4).fill(clean.invocations[0]) },
    { ...evaluated, invocations: [...evaluated.invocations, evaluated.invocations[0]] },
    { ...clean, invocations: clean.invocations[0] },
    { ...clean, invocations: [null] },
    { ...clean, invocations: [{ ...clean.invocations[0], invocationOrdinal: 2 }] },
    { ...clean, invocations: [{ ...clean.invocations[0], batchOrdinal: 1 }] },
    { ...evaluated, invocations: [{ ...evaluated.invocations[0], applicationRetryOrdinal: 1 }] },
    { ...evaluated, invocations: [{ ...evaluated.invocations[0], batchOrdinal: 2 }] },
    { ...clean, invocations: [{ ...clean.invocations[0], startedAt: expiresAt }] },
    { ...clean, invocations: [{ ...clean.invocations[0], startedAt: new Date(startedAt.getTime() - 1) }] },
  ]) {
    assert.equal(isAIOperationSnapshot(data), false);
    await rejectDocument(data);
  }
});

test("preserves reported zero, distinguishes partial usage and rejects inconsistent usage or outcomes", async () => {
  const raw = { ...generation, invocations: [{ ...invocation, inputTokens: 0, outputTokens: -1, totalTokens: null }] };
  const [partial] = (await validated(raw)).invocations;
  assert.deepEqual([partial.inputTokens, partial.outputTokens, partial.totalTokens, partial.usageAvailability], [0, null, null, "partial"]);
  const [reported] = (await validated({ ...raw, invocations: [{ ...invocation, inputTokens: 0, outputTokens: 0, totalTokens: 0 }] })).invocations;
  assert.equal(reported.usageAvailability, "reported");
  const [unknown] = (await validated(generation)).invocations;
  assert.deepEqual([unknown.inputTokens, unknown.outputTokens, unknown.totalTokens, unknown.usageAvailability], [null, null, null, "unavailable"]);
  const clean = buildAIOperationMetadata(generation);
  for (const patch of [{ usageAvailability: "reported" }, { outcome: "failed" }, { errorCategory: "internal_error" },
    { outcome: "unobserved", durationMs: 0 }, { sdkRetryObservability: "unknown" }]) {
    await rejectDocument({ ...clean, invocations: [{ ...clean.invocations[0], ...patch }] });
  }
});

test("approves exact provider/model pairs and suppresses model-like secrets and cross-provider aliases", async () => {
  assert.equal(approvedModelLabel("groq", rawModel), "GPT-OSS 20B");
  for (const [provider, model] of [
    ["openai", rawModel], ["gemini", rawModel], ["groq", rawModel.toUpperCase()],
    ["groq", rawModel + " "], ["groq", "synthetic.key-looking-model"], ["groq", "constructor"],
  ]) assert.equal(approvedModelLabel(provider, model), null);
  const openai = { provider: "openai", configuredModel: rawModel };
  const resolved = await validated({ ...generation, ...openai, invocations: [
    { ...invocation, ...openai, sdkRetryObservability: "unknown" },
  ] });
  assert.equal(resolved.configuredModel, null);
  const clean = buildAIOperationMetadata(generation);
  await rejectDocument({ ...clean, configuredModel: "synthetic.key-looking-model" });
  await rejectDocument({ ...clean, provider: "gemini" });
  await rejectDocument({ ...clean, invocations: [{ ...clean.invocations[0], provider: "gemini" }] });
  await rejectDocument({ ...clean, invocations: [{ ...clean.invocations[0], configuredModel: null }] });
});

test("allowlists fresh metadata and discards synthetic private fields and payloads at both levels", async () => {
  const marker = "SYNTHETIC_PRIVATE_MARKER";
  const privateFields = Object.fromEntries([
    "apiKey", "password", "credentials", "jwt", "authorization", "authorizationHeaders", "prompt", "systemInstruction",
    "questions", "answer", "expectedAnswer", "feedback", "rawRequest", "rawResponse", "message", "stack", "profile",
    "userId", "interviewId", "evaluationId", "providerReportedModel",
  ].map((key) => [key, { value: marker }]));
  const raw = {
    ...generation, ...privateFields,
    invocations: [{ ...invocation, ...privateFields, inputTokens: { value: marker }, errorCategory: new Error(marker) }],
  };
  Object.defineProperty(raw, "ignored", { get() { throw new Error(marker); } });
  const safe = await validated(raw);
  assert.deepEqual(safe, buildAIOperationMetadata(generation));
  assert.notEqual(safe.startedAt, startedAt);
  assert.notEqual(safe.invocations, raw.invocations);
  assert.doesNotMatch(JSON.stringify(safe), new RegExp(marker));
  assert.equal(isAIOperationSnapshot({ ...safe, prompt: marker }), false);
  const decorated = Object.assign([...safe.invocations], { rawResponse: marker });
  assert.equal(isAIOperationSnapshot({ ...safe, invocations: decorated }), false);
  const decoratedInput = Object.assign([...raw.invocations], { rawResponse: marker });
  assert.deepEqual(buildAIOperationMetadata({ ...raw, invocations: decoratedInput }), safe);
  await rejectDocument({ ...safe, prompt: marker });
  await rejectDocument({ ...safe, invocations: [{ ...safe.invocations[0], rawResponse: { text: marker } }] });
});

test("rejects non-metadata objects and sparse or accessor-backed invocations", () => {
  class ProviderResponse { constructor() { Object.assign(this, generation); } }
  const sparse = Array(1);
  const accessor = [];
  Object.defineProperty(accessor, "0", { get() { throw new Error("Must not run"); } });
  for (const value of [
    new Error("Synthetic"), new ProviderResponse(), new AIOperation(open), [],
    { ...generation, invocations: sparse }, { ...generation, invocations: accessor },
    { ...generation, invocations: [new Error("Synthetic")] },
  ]) assert.throws(() => buildAIOperationMetadata(value), /telemetry/);
});
