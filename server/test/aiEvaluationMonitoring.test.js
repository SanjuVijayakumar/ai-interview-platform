import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import mongoose from "mongoose";
import InterviewResult from "../models/InterviewResult.js";
import User from "../models/User.js";
import { createEvaluateSession } from "../routes/mockSessionRoutes.js";
import { createAIAdapter } from "../services/aiProviders/geminiAdapter.js";
import { createAIOperationRecorder } from "../services/aiTelemetry/aiTelemetryRecorder.js";

const marker = "PRIVATE_EVALUATION_MONITORING_MARKER";
const leaseMs = 600000;

async function evaluate(t, {
  count = 1, blank, currentStatus = "not-requested", attempts = 0, retry = false, fault,
} = {}) {
  const id = new mongoose.Types.ObjectId();
  const user = new mongoose.Types.ObjectId();
  const interview = new mongoose.Types.ObjectId();
  const req = Object.assign(new EventEmitter(), {
    body: { retry }, params: { sessionId: String(id) }, user: { userId: String(user) },
    authSession: { userId: String(user), authVersion: 0, expiresAt: Date.now() / 1000 + 300 },
  });
  const res = Object.assign(new EventEmitter(), {
    status(code) { this.statusCode = code; return this; },
    json(body) {
      this.body = body;
      if (fault !== "no_http_event") this.emit(fault === "after_completion_close" ? "close" : "finish");
      return this;
    },
  });
  let active = true;
  let writes = 0;
  let calls = 0;
  const snapshots = [];
  const diagnostics = [];
  const recorder = createAIOperationRecorder({
    repository: { async write(snapshot) { snapshots.push(snapshot); if (fault === "telemetry") throw new Error(marker); return "written"; } },
    emitDiagnostic: (entry) => diagnostics.push(entry),
  });
  const now = Date.now();
  let current = {
    _id: id, user, interview, status: "completed", completedAt: new Date(now), totalQuestions: count,
    evaluationStatus: currentStatus, evaluationAttemptCount: attempts,
    ...(fault === "expired_recovery" ? { evaluationStartedAt: new Date(now - leaseMs - 10), evaluationClaimExpiresAt: new Date(now - 10) } : {}),
    answers: Array.from({ length: count }, () => ({
      question: new mongoose.Types.ObjectId(), questionText: marker, category: "Technical", difficulty: "Advanced",
      answerText: blank ? "" : fault === "local_input" ? marker.repeat(450) : marker, referenceAnswerSnapshot: marker,
      toObject() { const { toObject, ...answer } = this; return answer; },
    })),
  };
  t.mock.method(User, "findById", () => ({ select: () => ({ lean: async () => active ? { _id: user, role: "user" } : null }) }));
  t.mock.method(InterviewResult, "findOne", async () => fault === "missing" ? null : current);
  t.mock.method(console, "warn", () => {});
  t.mock.method(InterviewResult, "findOneAndUpdate", async (filter, update) => {
    writes++;
    if (update.$inc) {
      if (fault === "claim_conflict") { current.evaluationStatus = "pending"; return null; }
      current = { ...current, ...update.$set, evaluationAttemptCount: current.evaluationAttemptCount + 1 };
      if (fault === "lease") current.evaluationClaimExpiresAt = new Date(now - 1);
      return current;
    }
    assert.equal(filter.evaluationStatus, "pending");
    assert.deepEqual(filter._id, id);
    if (fault === "unconfirmed" || (fault === "completion_write" && update.$set.evaluationStatus === "completed")) throw new Error(marker);
    if (fault === "claim_lost") {
      current = { ...current, evaluationStatus: "completed", evaluationAttemptCount: attempts + 2 };
      return null;
    }
    if (fault === "during_completion_close" && update.$set.evaluationStatus === "completed") res.emit("close");
    current = { ...current, ...update.$set };
    return current;
  });
  const model = marker;
  const client = { models: { async generateContent({ contents, config }) {
    calls++;
    if (fault === "provider" && calls === 2) throw Object.assign(new Error(marker), { status: 503, code: "UNAVAILABLE" });
    if (fault === "invalid_sdk") return { text: marker };
    if (fault === "invalid_rubric") return { text: "{}" };
    if (fault === "caller") res.emit("close");
    if (fault === "authorization") active = false;
    const data = JSON.parse(contents.split("\n").at(-1));
    assert.equal(config.abortSignal.aborted, fault === "caller");
    return { text: JSON.stringify({ evaluations: data.map(({ questionId, rubric }) => ({
      questionId, dimensions: rubric.dimensions.map(({ key }) => ({ key, score: 80, rationale: marker })),
      strengths: [marker], weaknesses: [], missingConcepts: [], improvementSuggestions: [],
      suggestedImprovedAnswer: marker, isUnanswered: false,
    })) }), usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 0 }, modelVersion: marker };
  } } };
  const handler = createEvaluateSession({
    recorder: fault === "disabled" ? undefined : recorder,
    providerFactory: async () => {
      if (fault === "configuration") throw Object.assign(new Error(marker), { code: "configuration" });
      const timeoutMs = fault === "deadline" ? 1 : 10000;
      if (fault === "deadline") await new Promise((resolve) => setTimeout(resolve, 10));
      return { ...await createAIAdapter({ client, apiKey: marker, model, timeoutMs }), provider: "gemini", model, timeoutMs };
    },
  });
  await handler(req, res);
  if (fault === "no_http_event") {
    assert.equal(current.evaluationStatus, "completed");
    assert.equal(recorder.state().activeOperations, 1);
    await new Promise((resolve) => setTimeout(resolve, 1050));
  }
  await recorder.shutdown();
  for (const privateValue of [marker, String(id), String(user), String(interview), ...current.answers.map(({ question }) => String(question))]) {
    assert.equal(JSON.stringify({ snapshots, diagnostics }).includes(privateValue), false);
  }
  assert.equal(res.listenerCount("close"), 0);
  assert.equal(res.listenerCount("finish"), 0);
  return { res, current, writes, calls, operations: snapshots.filter(({ outcome }) => outcome !== "open") };
}

test("evaluation monitoring admits only newly won claims", async (t) => {
  for (const [name, options, status] of [
    ["cached", { currentStatus: "completed" }, 200], ["pending", { currentStatus: "pending" }, 202],
    ["claim_conflict", { fault: "claim_conflict" }, 202], ["retry_limit", { currentStatus: "failed", attempts: 3, retry: true }, 409],
    ["rejected_retry", { retry: true }, 409], ["invalid_session", { fault: "missing" }, 404],
    ["expired_recovery", { currentStatus: "pending", attempts: 1, fault: "expired_recovery" }, 409],
  ]) await t.test(name, async (t) => {
    const result = await evaluate(t, options);
    assert.equal(result.res.statusCode, status);
    assert.equal(result.calls, 0);
    assert.deepEqual(result.operations, []);
  });
});

test("evaluation confirms completion and observes actual batches", async (t) => {
  for (const [name, options, batches] of [
    ["single", {}, 1], ["multi", { count: 11 }, 2], ["max", { count: 50 }, 5], ["blank", { blank: true }, 0],
    ["explicit_retry", { currentStatus: "failed", attempts: 1, retry: true }, 1],
    ["after_completion_close", { fault: "after_completion_close" }, 1],
    ["during_completion_close", { fault: "during_completion_close" }, 1],
    ["no_http_event", { fault: "no_http_event" }, 1],
    ["telemetry_failure", { fault: "telemetry" }, 1], ["disabled", { fault: "disabled" }, 1],
  ]) await t.test(name, async (t) => {
    const { calls, operations, current, res } = await evaluate(t, options);
    assert.equal(res.statusCode, 200);
    assert.equal(current.evaluationStatus, "completed");
    assert.equal(calls, batches);
    if (name === "disabled") return assert.deepEqual(operations, []);
    assert.equal(operations.length, 1);
    const [operation] = operations;
    assert.equal(operation.outcome, "succeeded");
    assert.equal(operation.persistenceOutcome, "completion_confirmed");
    assert.equal(operation.trigger, name === "explicit_retry" ? "explicit_retry" : "initial_claim");
    assert.equal(operation.httpStatus, name.endsWith("_close") || name === "no_http_event" ? null : 200);
    assert.deepEqual(operation.invocations.map((item) => [item.batchOrdinal, item.applicationRetryOrdinal, item.inputTokens, item.outputTokens, item.totalTokens]),
      Array.from({ length: batches }, (_, index) => [index + 1, 0, 5, 0, null]));
  });
});

test("evaluation separates provider, validation, lease, claim and write outcomes", async (t) => {
  for (const [fault, count, calls, category, persistenceOutcome, status] of [
    ["configuration", 1, 0, "configuration", "failure_confirmed", 502],
    ["provider", 11, 2, "provider_unavailable", "failure_confirmed", 502],
    ["invalid_sdk", 1, 1, "invalid_output", "failure_confirmed", 502],
    ["invalid_rubric", 1, 1, "local_validation", "failure_confirmed", 502],
    ["local_input", 8, 0, "local_validation", "failure_confirmed", 502],
    ["deadline", 1, 0, "timeout", "failure_confirmed", 502],
    ["caller", 1, 1, "caller_disconnected", "failure_confirmed", null],
    ["authorization", 11, 1, "authorization_lost", "failure_confirmed", 401],
    ["lease", 1, 0, "lease_expired", "failure_confirmed", 502],
    ["claim_lost", 1, 1, "lost_claim", "claim_lost", 200],
    ["unconfirmed", 1, 1, "persistence_failure", "write_unconfirmed", 500],
    ["completion_write", 1, 1, "persistence_failure", "failure_confirmed", 502],
  ]) await t.test(fault, async (t) => {
    const result = await evaluate(t, { count, fault });
    assert.equal(result.calls, calls);
    assert.equal(result.operations.length, 1);
    const [operation] = result.operations;
    assert.equal(operation.invocations.length, calls);
    assert.equal(operation.errorCategory ?? operation.cancellationReason, category);
    assert.equal(operation.persistenceOutcome, persistenceOutcome);
    assert.equal(operation.httpStatus, status);
    assert.equal(result.current.overallScore, undefined);
  });
});
