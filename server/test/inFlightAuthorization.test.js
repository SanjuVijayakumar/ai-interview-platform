import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import express from "express";
import mongoose from "mongoose";
import User from "../models/User.js";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import Question from "../models/Question.js";
import mockSessionRoutes from "../routes/mockSessionRoutes.js";
import aiQuestionRoutes from "../routes/aiQuestionRoutes.js";
import { createAIAdapter } from "../services/aiProviders/geminiAdapter.js";
import { AuthorizationError } from "../middleware/authMiddleware.js";
import { issueAuthToken } from "../utils/authToken.js";

const SECRET = "isolated-in-flight-check-test-secret";
const LEASE_MS = 10 * 60 * 1000;
const invalidToken = { success: false, message: "Invalid authentication token." };
const id = () => new mongoose.Types.ObjectId();

test("Gemini reauthorizes after backoff and blocks the next dispatch", async () => {
  let dispatches = 0;
  let authorized = true;
  const adapter = await createAIAdapter({
    apiKey: "synthetic-key", model: "synthetic-model", timeoutMs: 60_000,
    client: { models: { async generateContent() {
      dispatches += 1;
      throw Object.assign(new Error('{"error":{"status":"UNAVAILABLE","message":"synthetic provider outage"}}'), { status: 503 });
    } } },
    sleepFn: async () => { authorized = false; },
  });
  await assert.rejects(adapter.generate({
    retry503: true,
    authorizeRetry: async () => {
      if (!authorized) throw new AuthorizationError("invalid");
    },
  }), AuthorizationError);
  assert.equal(dispatches, 1);
});

const mongoTestUri = process.env.MONGO_TEST_URI;
test("standalone in-flight authorization and evaluation recovery", {
  skip: mongoTestUri ? false : "Set MONGO_TEST_URI to a dedicated standalone test database",
}, async (t) => {
  const uri = new URL(mongoTestUri);
  assert.match(decodeURIComponent(uri.pathname.slice(1)), /(^|[-_])test($|[-_])/i);
  uri.pathname = `/prepx_recheck_test_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const env = { JWT_SECRET: SECRET, AI_PROVIDER: "gemini", GEMINI_API_KEY: "synthetic-key", GEMINI_MODEL: "synthetic-model", AI_REQUEST_TIMEOUT_MS: "60000" };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  await mongoose.connect(uri.toString(), { autoCreate: false, autoIndex: false });
  t.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const hello = await mongoose.connection.db.command({ hello: 1 });
  assert.equal(hello.setName, undefined);
  assert.notEqual(hello.msg, "isdbgrid");
  const app = express();
  app.use(express.json());
  app.use("/api/interviews", aiQuestionRoutes);
  app.use("/api", mockSessionRoutes);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const actualFetch = globalThis.fetch;

  async function fixture({ count = 1, answer = "Saved answer", status = "completed", ...evaluation } = {}) {
    const user = id();
    const interview = id();
    await User.collection.insertOne({ _id: user, role: "user", skills: ["JS"] });
    await Interview.collection.insertOne({ _id: interview, user, title: "Practice", category: "Technical", difficulty: "Intermediate" });
    const answers = Array.from({ length: count }, (_, index) => ({
      question: id(), questionText: `Question ${index + 1}`, category: "Technical", difficulty: "Intermediate",
      referenceAnswerSnapshot: "Private reference", answerText: answer, order: index + 1,
    }));
    await Question.collection.insertMany(answers.map(({ question, questionText, category, difficulty, order }) =>
      ({ _id: question, interview, questionText, category, difficulty, order, expectedAnswer: "Private reference" })));
    const session = id();
    await InterviewResult.collection.insertOne({
      _id: session, user, interview, status, startedAt: new Date(), completedAt: status === "completed" ? new Date() : null,
      answers, totalQuestions: count, evaluationStatus: "not-requested", evaluationAttemptCount: 0, ...evaluation,
    });
    const token = (version = 0) => issueAuthToken({ userId: String(user), role: "user", authVersion: version });
    const path = `/mock-sessions/${session}`;
    return {
      user, interview, session, answers, token, path, evaluationPath: `${path}/evaluation`,
      async request(endpoint, { method = "POST", body = {}, bearer = token(), signal } = {}) {
        const response = await actualFetch(`${base}${endpoint}`, {
          method, headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
          ...(method === "GET" ? {} : { body: JSON.stringify(body) }), signal,
        });
        return { status: response.status, body: await response.json() };
      },
      read: () => InterviewResult.collection.findOne({ _id: session }),
      setState: (accountStatus, version) => User.collection.updateOne({ _id: user }, { $set: {
        accountStatus, authVersion: version, accountStatusVersion: version, accountStatusChangedAt: new Date(),
      } }),
    };
  }

  function beforeCheckpoint(t, f, ordinal, action) {
    let checkpoints = 0;
    const find = User.collection.findOne;
    return t.mock.method(User.collection, "findOne", async function (filter, options) {
      if (String(filter._id) === String(f.user) && options?.timeoutMS === 5000) {
        assert.equal(options.readPreference, "primary");
        assert.equal(options.promoteValues, false);
        if (++checkpoints === ordinal) await action();
      }
      return find.call(this, filter, options);
    });
  }

  function mockGemini(t, response) {
    const calls = [];
    t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.match(String(url), /:generateContent$/);
      const body = JSON.parse(options.body);
      calls.push({ body, signal: options.signal });
      const data = await response(body, calls.length, options.signal);
      return new Response(JSON.stringify({
        candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: JSON.stringify(data) }] } }],
      }), { headers: { "Content-Type": "application/json" } });
    });
    return calls;
  }

  function evaluationOutput(body, score = 80) {
    const prompt = body.contents[0].parts[0].text;
    const questions = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1));
    return { evaluations: questions.map(({ questionId, rubric }) => ({
      questionId,
      dimensions: rubric.dimensions.map(({ key }) => ({ key, score, rationale: "Supported by the saved answer." })),
      strengths: ["Clear explanation"], weaknesses: [], missingConcepts: [], improvementSuggestions: [],
      suggestedImprovedAnswer: "Add an example.", isUnanswered: false,
    })) };
  }

  await t.test("mock create, autosave and completion are denied after initial middleware authorization", async (t) => {
    for (const kind of ["create", "autosave", "complete"]) {
      const f = await fixture({ status: "in-progress" });
      const before = beforeCheckpoint(t, f, 1, () => f.setState("suspended", 1));
      const endpoint = kind === "create" ? `/interviews/${f.interview}/sessions`
        : kind === "complete" ? `${f.path}/complete` : `${f.path}/answers/${f.answers[0].question}`;
      const options = kind === "autosave" ? { method: "PATCH", body: { answerText: "New answer" } } : {};
      assert.deepEqual(await f.request(endpoint, options), { status: 401, body: invalidToken });
      assert.equal(await InterviewResult.countDocuments({ user: f.user }), 1);
      assert.equal((await f.read()).status, "in-progress");
      assert.equal((await f.read()).answers[0].answerText, "Saved answer");
      before.mock.restore();
      await f.setState("active", 2);
      assert.equal((await f.request(endpoint, options)).status, 401);
      assert.equal((await f.request(endpoint, { ...options, bearer: f.token(2) })).status, kind === "create" ? 201 : 200);
    }
  });

  await t.test("authorization read failure fails closed and leaks no database detail", async (t) => {
    const f = await fixture({ status: "in-progress" });
    t.mock.method(console, "error", () => {});
    beforeCheckpoint(t, f, 1, () => { throw Object.assign(new Error("synthetic private database details"), { name: "MongoNetworkError" }); });
    const result = await f.request(`${f.path}/complete`);
    assert.equal(result.status, 503);
    assert.equal(result.body.message, "Authentication service is temporarily unavailable. Please try again.");
    assert.equal((await f.read()).status, "in-progress");
  });

  await t.test("question generation stops before dispatch or withholds previews after revocation", async (t) => {
    const preflight = await fixture();
    const preview = await fixture();
    beforeCheckpoint(t, preflight, 1, () => preflight.setState("active", 1));
    const questions = [{
      questionText: "How would you model this data?", difficulty: "Intermediate", category: "Technical",
      expectedAnswer: "Discuss entities, constraints, and access patterns.",
    }];
    const calls = mockGemini(t, async () => {
      await preview.setState("suspended", 1);
      return { questions };
    });
    const generate = (f, overrides) => f.request(`/interviews/${f.interview}/generate-questions`, {
      body: { count: 1 }, ...overrides,
    });
    assert.deepEqual(await generate(preflight), { status: 401, body: invalidToken });
    assert.equal(calls.length, 0);
    assert.deepEqual(await generate(preview), { status: 401, body: invalidToken });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].signal);
  });

  await t.test("evaluation checks before claim, first dispatch, later batches, and finalization", async (t) => {
    const beforeClaim = await fixture();
    const beforeDispatch = await fixture();
    const betweenBatches = await fixture({ count: 11 });
    const beforeFinalize = await fixture();
    beforeCheckpoint(t, beforeClaim, 1, () => beforeClaim.setState("suspended", 1));
    beforeCheckpoint(t, beforeDispatch, 2, () => beforeDispatch.setState("active", 1));
    const calls = mockGemini(t, async (body, call) => {
      const current = call === 1 ? betweenBatches : beforeFinalize;
      await current.setState("suspended", 1);
      return evaluationOutput(body);
    });
    for (const [f, attempts, dispatches] of [
      [beforeClaim, 0, 0], [beforeDispatch, 1, 0], [betweenBatches, 1, 1], [beforeFinalize, 1, 2],
    ]) {
      assert.deepEqual(await f.request(f.evaluationPath, { body: { retry: false } }), { status: 401, body: invalidToken });
      assert.equal(calls.length, dispatches);
      const stored = await f.read();
      assert.equal(stored.evaluationAttemptCount, attempts);
      assert.equal(stored.evaluationStatus, attempts ? "failed" : "not-requested");
      assert.equal(stored.evaluationErrorCode, attempts ? "evaluation_interrupted" : undefined);
      assert.equal(stored.evaluationClaimExpiresAt, undefined);
      assert.deepEqual(stored.answers.map(({ answerText }) => answerText), f.answers.map(({ answerText }) => answerText));
      assert.equal(stored.overallScore, undefined);
    }
  });

  await t.test("a failed evaluation recheck settles only the owned claim and preserves stored results", async (t) => {
    const f = await fixture({ evaluationStatus: "failed", evaluationAttemptCount: 1, overallScore: 76 });
    t.mock.method(console, "error", () => {});
    beforeCheckpoint(t, f, 2, () => { throw Object.assign(new Error("synthetic lookup failure"), { name: "MongoNetworkError" }); });
    const calls = mockGemini(t, () => assert.fail("Dispatch after a failed authorization read"));
    const result = await f.request(f.evaluationPath, { body: { retry: true } });
    assert.equal(result.status, 503);
    assert.equal(calls.length, 0);
    const stored = await f.read();
    assert.equal(stored.evaluationAttemptCount, 2);
    assert.equal(stored.evaluationStatus, "failed");
    assert.equal(stored.evaluationErrorCode, "evaluation_interrupted");
    assert.equal(stored.overallScore, 76);
    assert.equal(stored.answers[0].answerText, "Saved answer");
  });

  await t.test("client disconnect aborts the provider signal and settles the claimed attempt", { timeout: 5000 }, async (t) => {
    const f = await fixture();
    const entered = Promise.withResolvers();
    const settled = Promise.withResolvers();
    const release = Promise.withResolvers();
    const controller = new AbortController();
    const findOneAndUpdate = InterviewResult.findOneAndUpdate;
    t.mock.method(InterviewResult, "findOneAndUpdate", async function (filter, update, options) {
      const saved = await findOneAndUpdate.call(this, filter, update, options);
      if (saved?.evaluationErrorCode === "evaluation_interrupted") settled.resolve();
      return saved;
    });
    let providerSignal;
    mockGemini(t, async (body, _call, signal) => {
      providerSignal = signal;
      signal.addEventListener("abort", () => release.resolve(), { once: true });
      entered.resolve();
      await release.promise;
      signal.throwIfAborted();
      return evaluationOutput(body);
    });
    const request = f.request(f.evaluationPath, { body: { retry: false }, signal: controller.signal });
    try {
      await Promise.race([entered.promise, request.then(() => assert.fail("Worker never dispatched"))]);
      controller.abort();
      await assert.rejects(request, { name: "AbortError" });
      await settled.promise;
      assert.equal(providerSignal.aborted, true);
      const stored = await f.read();
      assert.equal(stored.evaluationStatus, "failed");
      assert.equal(stored.evaluationAttemptCount, 1);
      assert.equal(stored.answers[0].answerText, "Saved answer");
    } finally {
      release.resolve();
      controller.abort();
    }
  });

  await t.test("recovery is bounded to an expired lease and an obsolete worker cannot overwrite the retry", async (t) => {
    const f = await fixture();
    const legacy = await fixture({ evaluationStatus: "pending", evaluationAttemptCount: 1, evaluationStartedAt: new Date(0) });
    const completed = await fixture({ evaluationStatus: "completed", evaluationAttemptCount: 2, overallScore: 92 });
    const firstProvider = Promise.withResolvers();
    const release = Promise.withResolvers();
    const calls = mockGemini(t, async (body, call) => {
      if (call === 1) {
        firstProvider.resolve();
        await release.promise;
      }
      return evaluationOutput(body, call === 1 ? 25 : 85);
    });
    const run = (target, retry = false) => target.request(target.evaluationPath, { body: { retry } });
    const old = run(f);
    try {
      await Promise.race([firstProvider.promise, old.then(() => assert.fail("Worker never dispatched"))]);
      assert.equal((await run(f)).status, 202);
      assert.equal((await run(legacy)).status, 202);
      assert.equal((await run(completed)).body.evaluation.overallScore, 92);
      const expiry = new Date(Date.now() - 1000);
      await InterviewResult.collection.updateOne({ _id: f.session }, { $set: {
        evaluationStartedAt: new Date(expiry.getTime() - LEASE_MS), evaluationClaimExpiresAt: expiry,
      } });
      const recovered = await run(f, true);
      assert.equal(recovered.status, 409);
      assert.equal(recovered.body.errorCode, "evaluation_interrupted");
      assert.equal(recovered.body.attemptCount, 1);
      assert.equal(calls.length, 1);
      const retry = await run(f, true);
      assert.equal(retry.status, 200);
      assert.equal(retry.body.evaluation.overallScore, 85);
      assert.equal(retry.body.attemptCount, 2);
      assert.equal(JSON.stringify(retry.body).includes("evaluationClaimExpiresAt"), false);
    } finally {
      release.resolve();
      await old;
    }
    assert.equal((await f.read()).overallScore, 85);
    assert.equal((await f.read()).answers[0].answerText, "Saved answer");
    assert.equal(calls.length, 2);
  });
});
