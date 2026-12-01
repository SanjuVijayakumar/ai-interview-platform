import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import mongoose from "mongoose";
import { createGenerateQuestions } from "../controllers/aiQuestionController.js";
import Interview from "../models/Interview.js";
import User from "../models/User.js";
import { createAIAdapter as gemini } from "../services/aiProviders/geminiAdapter.js";
import { createAIAdapter as openai } from "../services/aiProviders/openaiAdapter.js";
import { createAIAdapter as groq } from "../services/aiProviders/groqAdapter.js";
import { createAIOperationRecorder } from "../services/aiTelemetry/aiTelemetryRecorder.js";

const marker = "PRIVATE_GENERATION_MARKER";
const question = { questionText: marker, expectedAnswer: marker, category: marker, difficulty: "Advanced" };
const text = JSON.stringify({ questions: [question] });
const valid = { text, usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 3, totalTokenCount: 9 } };
const unavailable = () => Object.assign(new Error(marker), { status: 503, code: "UNAVAILABLE" });

async function fixture(t, { sdk = async () => valid, sleepFn, provider = "gemini", configError,
  validBody = true, owned = true, authorized = true, disabled, broken, rejected, closeOnWrite, revoke, writeError,
} = {}) {
  const id = new mongoose.Types.ObjectId();
  const req = Object.assign(new EventEmitter(), {
    body: { count: validBody ? 1 : 0 }, params: { interviewId: String(id) }, user: { userId: String(id) },
    authSession: { userId: String(id), authVersion: 0, expiresAt: Date.now() / 1000 + 300 },
  });
  const res = Object.assign(new EventEmitter(), {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  });
  t.mock.method(Interview, "findOne", async () => owned ? { _id: id, title: marker, category: marker, difficulty: "Advanced" } : null);
  let active = authorized;
  t.mock.method(User, "findById", (_id, _projection, options) => ({
    select: () => options ? { lean: async () => active ? { _id: id, role: "user" } : null } : { skills: [marker] },
  }));
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  const snapshots = [];
  const diagnostics = [];
  const recorder = createAIOperationRecorder({
    repository: { async write(snapshot) { snapshots.push(snapshot); if (writeError) throw new Error(marker); return "written"; } },
    emitDiagnostic: (entry) => diagnostics.push(entry),
  });
  let calls = 0;
  const dispatch = (...args) => {
    calls++;
    if (revoke) active = false;
    return sdk(...args);
  };
  const model = provider === "groq" ? "openai/gpt-oss-20b" : marker;
  const adapters = { gemini, openai, groq };
  const clients = {
    gemini: { models: { generateContent: dispatch } },
    openai: { responses: { create: dispatch } },
    groq: { chat: { completions: { create: dispatch } } },
  };
  const handler = createGenerateQuestions({
    recorder: disabled ? undefined : broken ? { start() { throw new Error(marker); } }
      : rejected ? { async start() { throw new Error(marker); } } : recorder,
    providerFactory: async () => {
      if (configError) throw Object.assign(new Error(marker), { code: "configuration" });
      return { ...await adapters[provider]({ client: clients[provider], model, apiKey: marker,
        timeoutMs: 30000, sleepFn: sleepFn && (() => sleepFn(res)) }), provider, model, timeoutMs: 30000 };
    },
  });
  const run = () => handler(req, res);
  const finish = async () => {
    if (closeOnWrite) res.emit("close");
    res.emit("finish");
    res.emit("close");
    res.emit("finish");
    await recorder.shutdown();
    assert.equal(res.listenerCount("finish"), 0);
    assert.equal(res.listenerCount("close"), 0);
    assert.equal(JSON.stringify({ snapshots, diagnostics }).includes(marker), false);
    assert.equal(JSON.stringify(snapshots).includes(String(id)), false);
    return { res, calls, operations: snapshots.filter(({ outcome }) => outcome !== "open") };
  };
  return { run, finish, req, res };
}

test("generation records finished previews and premature close exactly once", async (t) => {
  for (const closeOnWrite of [false, true]) await t.test(String(closeOnWrite), async (t) => {
    const f = await fixture(t, { closeOnWrite });
    await f.run();
    const { operations } = await f.finish();
    const [operation] = operations;
    assert.equal(operations.length, 1);
    assert.equal(operation.outcome, closeOnWrite ? "cancelled" : "succeeded");
    assert.equal(operation.httpStatus, closeOnWrite ? null : 200);
    const [invocation] = operation.invocations;
    assert.deepEqual([invocation.inputTokens, invocation.outputTokens, invocation.totalTokens], [0, 3, 9]);
    assert.equal(operation.configuredModel, null);
  });
});

test("generation admission, configuration and failure isolation", async (t) => {
  for (const [option, status, category] of [
    ["invalid", 400], ["unowned", 404], ["anonymous", 401], ["configError", 503, "configuration"],
    ["broken", 200], ["rejected", 200], ["disabled", 200], ["writeError", 200],
  ]) await t.test(option, async (t) => {
    const f = await fixture(t, { validBody: option !== "invalid", owned: option !== "unowned", [option]: true });
    if (option === "anonymous") {
      const { default: authenticate } = await import("../middleware/authMiddleware.js");
      f.req.headers = {};
      await authenticate(f.req, f.res, f.run);
    } else await f.run();
    const { operations, res } = await f.finish();
    assert.equal(res.statusCode, status);
    if (category) {
      assert.equal(operations[0].errorCategory, category);
      assert.equal(operations[0].invocations.length, 0);
    } else if (option !== "writeError") assert.equal(operations.length, 0);
  });
});

test("Gemini observes dispatches across retry success, exhaustion and backoff cancellation", async (t) => {
  for (const scenario of ["success", "exhausted", "cancelled"]) await t.test(scenario, async (t) => {
    let calls = 0;
    const f = await fixture(t, {
      sdk: async () => {
        calls++;
        if (scenario !== "success" || calls === 1) throw unavailable();
        return valid;
      },
      sleepFn: async (res) => { if (scenario === "cancelled") res.emit("close"); },
    });
    await f.run();
    const { operations } = await f.finish();
    assert.equal(operations.length, 1);
    const [operation] = operations;
    assert.equal(operation.outcome, { success: "succeeded", exhausted: "failed", cancelled: "cancelled" }[scenario]);
    assert.deepEqual(operation.invocations.map((item) => item.applicationRetryOrdinal), [...Array(calls).keys()]);
    assert.equal(operation.invocations[0].upstreamHttpStatus, 503);
    assert.equal(calls, { success: 2, exhausted: 3, cancelled: 1 }[scenario]);
  });
});

test("generation separates provider outcomes, local validation and authorization", async (t) => {
  for (const [category, sdk, revoke, stage] of [
    ["refused", async () => ({ ...valid, promptFeedback: { blockReason: "SAFETY" } })],
    ["incomplete_output", async () => ({ ...valid, candidates: [{ finishReason: "MAX_TOKENS" }] })],
    ["invalid_output", async () => ({ text: marker })],
    ["local_validation", async () => ({ text: "{}" }), false, "output_validation"],
    ["timeout", async () => { throw Object.assign(new Error(marker), { code: "ETIMEDOUT" }); }],
    ["authorization_lost", async () => valid, true, "final_authorization"],
  ]) await t.test(category, async (t) => {
    const f = await fixture(t, { sdk, revoke, closeOnWrite: category === "timeout" });
    await f.run();
    const { operations: [operation] } = await f.finish();
    assert.equal(operation.errorCategory ?? operation.cancellationReason, category);
    assert.equal(operation.terminalStage, stage ?? "provider_invocation");
    assert.equal(operation.invocations[0].outcome, stage ? "succeeded" : "failed");
  });
});

test("OpenAI and Groq retain SDK retry behavior and record only validated usage", async (t) => {
  for (const provider of ["openai", "groq"]) await t.test(provider, async (t) => {
    const data = provider === "openai" ? { output_text: text, usage: { input_tokens: -1, output_tokens: 0, total_tokens: Infinity } }
      : { choices: [{ message: { content: text } }], usage: { prompt_tokens: 0.5, completion_tokens: 0, total_tokens: 1e10 } };
    const f = await fixture(t, { provider, sdk: () => Object.assign(
      Promise.resolve({ ...data, id: marker, model: marker }),
      { asResponse: async () => ({ status: 201 }) },
    ) });
    await f.run();
    const { calls, operations: [operation] } = await f.finish();
    assert.equal(calls, 1);
    const [item] = operation.invocations;
    assert.deepEqual([item.inputTokens, item.outputTokens, item.totalTokens, item.upstreamHttpStatus], [null, 0, null, 201]);
    assert.equal(item.sdkRetryObservability, provider === "openai" ? "unknown" : "single_transport_configured");
    assert.equal(item.configuredModel, provider === "openai" ? null : "GPT-OSS 20B");
  });
});

test("late SDK completion cannot change a disconnected operation", async (t) => {
  const pending = Promise.withResolvers();
  const dispatched = Promise.withResolvers();
  const f = await fixture(t, { sdk: () => { dispatched.resolve(); return pending.promise; } });
  const request = f.run();
  await dispatched.promise;
  f.res.emit("close");
  pending.resolve(valid);
  await request;
  const { operations } = await f.finish();
  assert.equal(operations.length, 1);
  assert.equal(operations[0].cancellationReason, "caller_disconnected");
  assert.equal(operations[0].httpStatus, null);
  assert.equal(operations[0].invocations[0].outcome, "unobserved");
});

test("optional SDK HTTP metadata failures leave the normal SDK promise authoritative", async (t) => {
  const f = await fixture(t, { provider: "openai", sdk: () => Object.assign(
    Promise.resolve({ output_text: text }),
    { asResponse: async () => { throw new Error(marker); } },
  ) });
  await f.run();
  const { res, operations: [operation] } = await f.finish();
  assert.equal(res.statusCode, 200);
  assert.equal(operation.invocations[0].upstreamHttpStatus, null);
});
