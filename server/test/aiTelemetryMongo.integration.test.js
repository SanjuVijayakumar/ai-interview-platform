import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mongoose from "mongoose";
import express from "express";
import { createServer } from "node:http";
import { createApp } from "../app.js";
import { createServerShutdown } from "../config/serverShutdown.js";
import { getAIMonitoringDetails, getAIMonitoringHistory, getAIMonitoringSummary,
  parseAIMonitoringQuery } from "../services/adminAIMonitoringService.js";
import AIOperation from "../models/AIOperation.js";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import User from "../models/User.js";
import authMiddleware from "../middleware/authMiddleware.js";
import questionRoutes from "../routes/questionRoutes.js";
import { createGenerateQuestions } from "../controllers/aiQuestionController.js";
import { createEvaluateSession } from "../routes/mockSessionRoutes.js";
import { createAIAdapter } from "../services/aiProviders/geminiAdapter.js";
import { signTestToken } from "./fixtures/authToken.js";
import { createAIOperationQueue } from "../services/aiTelemetry/aiTelemetryQueue.js";
import { createAIOperationRecorder } from "../services/aiTelemetry/aiTelemetryRecorder.js";
import { createAIOperationRepository, TelemetryWriteError } from "../services/aiTelemetry/aiTelemetryRepository.js";
import { createTelemetryRecorder } from "../services/aiTelemetry/aiTelemetryRuntime.js";
import { buildAIOperationMetadata, isAIOperationSnapshot } from "../utils/aiTelemetryMetadata.js";

const testUri = process.env.AI_TELEMETRY_TEST_URI;
const generation = { operationType: "question_generation", trigger: "generate" };
const evaluation = { operationType: "answer_evaluation", trigger: "explicit_retry" };
const completed = { outcome: "succeeded", terminalStage: "preview_response", httpStatus: 200 };
const failed = { outcome: "failed", terminalStage: "configuration", errorCategory: "configuration" };
const cancelled = { outcome: "cancelled", terminalStage: "provider_invocation", cancellationReason: "caller_disconnected" };
const settled = { outcome: "succeeded", terminalStage: "result_settlement", persistenceOutcome: "completion_confirmed" };
const marker = "PRIVATE_SYNTHETIC_A7_DATABASE_MARKER";
const startedAt = new Date("2026-01-01T00:00:00Z");
const expiresAt = new Date("2026-04-01T00:00:00Z");

function snapshots() {
  const admission = { ...generation, _id: randomUUID(), startedAt, expiresAt };
  const start = buildAIOperationMetadata(admission);
  const terminal = buildAIOperationMetadata({
    ...admission, ...failed, completedAt: new Date(startedAt.getTime() + 10), invocationCapture: "complete",
  });
  return { start, terminal, competing: { ...terminal, ...cancelled, errorCategory: null } };
}

async function waitUntil(predicate) {
  const deadline = performance.now() + 5000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, "Expected work to settle");
    await delay(5);
  }
}

function isolatedTarget(uriText) {
  const uri = new URL(uriText);
  assert.ok(uri.protocol === "mongodb:" && uri.hostname === "127.0.0.1" && !uri.username && !uri.password &&
    !uri.search && !uri.hash && Number(uri.port) >= 1024 && Number(uri.port) !== 27017, "Use a credential-free disposable loopback endpoint");
  const seed = uri.pathname.slice(1);
  assert.match(seed, /^a7_telemetry_test_[a-f0-9]{8,24}$/);
  const pid = Number(process.env.AI_TELEMETRY_TEST_PID);
  assert.ok(Number.isSafeInteger(pid) && pid > 0, "Supply the disposable mongod PID");
  const path = process.env.AI_TELEMETRY_TEST_DBPATH ?? "";
  assert.ok(isAbsolute(path) && basename(path) === "db");
  assert.match(basename(dirname(path)), /^\.a7-mongo-[a-f0-9]{32}$/);
  uri.pathname = "/" + seed + "_" + randomUUID().replaceAll("-", "").slice(0, 12);
  return { uri, pid, path };
}

test("real standalone AI telemetry integration", {
  skip: testUri ? false : "Set AI_TELEMETRY_TEST_URI, AI_TELEMETRY_TEST_PID and AI_TELEMETRY_TEST_DBPATH for a disposable standalone mongod",
}, async (t) => {
  const { uri, pid, path } = isolatedTarget(testUri);
  const dbName = uri.pathname.slice(1);
  const appName = dbName + "_client";
  const driverOptions = { directConnection: true, serverSelectionTimeoutMS: 1000, retryWrites: false, retryReads: false, monitorCommands: true };
  const client = new mongoose.mongo.MongoClient(uri.href, { ...driverOptions, appName, maxPoolSize: 12 });
  let disposableDb;
  t.after(async () => {
    try { if (disposableDb) await disposableDb.dropDatabase(); } finally { await client.close(); }
  });
  await client.connect();
  const admin = client.db("admin");
  const hello = await admin.command({ hello: 1 });
  const { parsed } = await admin.command({ getCmdLineOpts: 1 });
  const status = await admin.command({ serverStatus: 1 });
  assert.equal(hello.setName, undefined);
  assert.notEqual(hello.msg, "isdbgrid");
  assert.equal(Number(status.pid), pid);
  assert.equal(resolve(parsed.storage.dbPath), resolve(path));
  assert.equal(parsed.net.bindIp, "127.0.0.1");
  assert.equal(Number(parsed.net.port), Number(uri.port));
  const db = client.db(dbName);
  assert.equal(db.databaseName, dbName);
  assert.deepEqual(await db.listCollections().toArray(), []);
  disposableDb = db;
  t.diagnostic("MongoDB " + status.version + "; Mongoose " + mongoose.version + "; standalone PID " + pid + "; database " + dbName);
  const connection = { readyState: 1, db };
  const repository = createAIOperationRepository({ enabled: true, connection });
  const collection = db.collection("ai_operations");
  const write = (snapshot) => repository.write(snapshot, { timeoutMs: 2000 });
  const commands = [];
  let duplicateErrors = 0;
  client.on("commandStarted", ({ commandName, command, databaseName }) => {
    if (databaseName === dbName && commandName === "update") commands.push(command.updates[0]);
  });
  client.on("commandSucceeded", ({ commandName, reply }) => {
    if (commandName === "update" && reply.writeErrors?.some(({ code }) => code === 11000)) duplicateErrors++;
  });

  await t.test("provisioning CLI verifies targets, is read-only by default, and applies idempotently without TTL", async (sub) => {
    const target = new URL(uri);
    target.pathname = "/a7_telemetry_test_" + randomUUID().replaceAll("-", "").slice(0, 24);
    const name = target.pathname.slice(1);
    const provisioningDb = client.db(name);
    assert.deepEqual(await provisioningDb.listCollections().toArray(), []);
    sub.after(() => provisioningDb.dropDatabase());
    const script = fileURLToPath(new URL("../scripts/provisionAITelemetry.js", import.meta.url));
    const launch = (database, args = [], env = {}) => promisify(execFile)(process.execPath, [
      script, "--database", database, ...args,
    ], { env: { ...process.env, AI_TELEMETRY_TEST_URI: target.href, ...env }, timeout: 20000 });
    const inspect = async (...args) => JSON.parse((await launch(name, args)).stdout);
    await assert.rejects(launch("unrelated", ["--apply"]), /outside the PrepX/);
    await assert.rejects(launch(name, ["--apply"], { AI_TELEMETRY_TEST_URI: uri.href }), /does not match the expected loopback database/);
    await assert.rejects(launch(name, ["--apply"], { AI_TELEMETRY_TEST_PID: String(pid + 1) }), /identity could not be verified/);
    assert.deepEqual((await inspect()).planned, ["create_collection", "create_sort_index"]);
    assert.deepEqual(await provisioningDb.listCollections().toArray(), []);
    const applied = await inspect("--apply");
    assert.deepEqual(await provisioningDb.listCollections({}, { nameOnly: true }).map(({ name }) => name).toArray(), ["ai_operations"]);
    assert.deepEqual(applied.indexes, [{ _id: 1 }, { startedAt: -1, _id: -1 }]);
    assert.deepEqual(await inspect("--apply"), applied);
    assert.deepEqual((await inspect()).planned, []);
    const namespace = provisioningDb.collection("ai_operations");
    assert.ok((await namespace.indexes()).every((index) => !Object.hasOwn(index, "expireAfterSeconds")));
    await namespace.createIndex({ startedAt: 1 });
    await assert.rejects(launch(name, ["--apply"]), /Unexpected or incompatible telemetry indexes/);
    assert.equal((await namespace.indexes()).length, 3);
  });

  await t.test("disabled and unprovisioned writes issue no update or implicit collection creation", async () => {
    const { start, terminal } = snapshots();
    const disabled = createAIOperationRepository({ connection });
    assert.equal(await disabled.write(start), "disabled");
    assert.equal(await disabled.write(terminal), "disabled");
    const recorder = createAIOperationRecorder({ repository: disabled });
    recorder.start(generation).finalize(failed);
    await recorder.shutdown();
    assert.equal(await write(start), "unprovisioned");
    assert.equal(await write(terminal), "unprovisioned");
    for (const env of [{}, { AI_TELEMETRY_ENABLED: "false" }, { AI_TELEMETRY_ENABLED: "TRUE" }]) {
      assert.equal(createTelemetryRecorder({ connection, env }), undefined);
    }
    const diagnostics = [];
    const runtime = createTelemetryRecorder({ connection, env: { AI_TELEMETRY_ENABLED: "true" },
      emitDiagnostic: (event) => diagnostics.push(event) });
    runtime.start(generation).finalize(failed);
    await runtime.shutdown();
    assert.ok(diagnostics.some(({ reason }) => reason === "unprovisioned"));
    assert.equal(commands.length, 0);
    assert.deepEqual(await db.listCollections().toArray(), []);
    await db.createCollection("ai_operations");
    const indexes = await collection.indexes();
    assert.deepEqual(indexes.map(({ name }) => name), ["_id_"]);
    assert.equal(indexes[0].expireAfterSeconds, undefined);
  });

  await t.test("real upserts preserve identity, admission, terminal state and expiry", async () => {
    const { start, terminal, competing } = snapshots();
    assert.equal(await write(start), "written");
    assert.deepEqual(await collection.findOne({ _id: start._id }), start);
    assert.equal(await write(start), "duplicate");
    assert.equal(await write({ ...terminal, expiresAt: new Date(expiresAt.getTime() + 1) }), "conflict");
    assert.deepEqual(await collection.findOne({ _id: start._id }), start);
    assert.equal(await write(terminal), "written");
    assert.equal(await write(terminal), "duplicate");
    assert.equal(await write(competing), "conflict");
    assert.equal(await write(start), "duplicate");
    assert.deepEqual(await collection.findOne({ _id: start._id }), terminal);
    const beforeStart = snapshots();
    assert.equal(await write(beforeStart.terminal), "written");
    assert.equal(await write(beforeStart.start), "duplicate");
    assert.deepEqual(await collection.findOne({ _id: beforeStart.start._id }), beforeStart.terminal);
    const command = commands.find(({ q, u, upsert }) => q._id === start._id && upsert &&
      u.$set?.outcome === "failed" && q.expiresAt.getTime() === expiresAt.getTime());
    assert.deepEqual(command.q, { _id: start._id, schemaVersion: 1, ...generation, startedAt, expiresAt, outcome: "open" });
    assert.equal(Object.hasOwn(command.u.$set, "expiresAt"), false);
    assert.equal(command.u.$setOnInsert._id, start._id);
  });

  await t.test("concurrent duplicate and competing writes retain one immutable terminal per UUID", async (sub) => {
    const initialDuplicates = duplicateErrors;
    for (let round = 0; round < 16; round++) {
      const { start, terminal, competing } = snapshots();
      const wave = Promise.withResolvers();
      const starts = Array(6).fill(start);
      const terminals = Array(5).fill(terminal);
      if (round < 8) {
        if (round % 2 === 0) await write(terminal);
        else await Promise.all(starts.map(write));
        terminals.push(competing, { ...terminal, expiresAt: new Date(expiresAt.getTime() + 1000) });
      }
      const input = round % 2 ? [...starts, ...terminals] : [...terminals, ...starts];
      const tasks = input.map((record) => wave.promise.then(() => write(record)));
      wave.resolve();
      const outcomes = await Promise.all(tasks);
      if (round < 8) assert.ok(outcomes.includes("conflict"));
      const current = await collection.findOne({ _id: start._id });
      assert.ok(["failed", "cancelled"].includes(current.outcome));
      assert.deepEqual(current.expiresAt, start.expiresAt);
      assert.equal(await collection.countDocuments({ _id: start._id }), 1);
      assert.equal(await write(start), "duplicate");
      assert.deepEqual(await collection.findOne({ _id: start._id }), current);
    }
    assert.ok(duplicateErrors > initialDuplicates);
    sub.diagnostic("16 race rounds, observed duplicate-key replies: " + (duplicateErrors - initialDuplicates));
  });

  await t.test("recorder persists synthetic provider, workflow, token and privacy cases", async () => {
    const diagnostics = [];
    const recorder = createAIOperationRecorder({ repository, emitDiagnostic: (event) => diagnostics.push(event),
      queueOptions: { writeTimeoutMs: 2000, shutdownTimeoutMs: 5000 } });
    const privateFields = Object.fromEntries([
      "apiKey", "jwt", "authorization", "prompt", "systemInstruction", "questions", "candidateAnswer",
      "expectedAnswer", "feedback", "userId", "interviewId", "evaluationId", "rawResponse", "message", "stack",
    ].map((key) => [key, marker]));
    const groq = recorder.start({ ...generation, ...privateFields });
    groq.resolveProvider({ provider: "groq", configuredModel: "openai/gpt-oss-20b", ...privateFields });
    groq.startInvocation(privateFields).finish({ ...privateFields, outcome: "succeeded", inputTokens: 0, outputTokens: NaN });
    assert.ok(groq.finalize({ ...completed, ...privateFields }));
    const gemini = recorder.start(generation);
    gemini.resolveProvider({ provider: "gemini", configuredModel: marker });
    for (let retry = 0; retry < 3; retry++) {
      const call = gemini.startInvocation({ applicationRetryOrdinal: retry });
      call.finish(retry < 2 ? { outcome: "failed", upstreamHttpStatus: 503, errorCategory: "provider_unavailable" } : { outcome: "succeeded" });
    }
    assert.ok(gemini.finalize(completed));
    const openai = recorder.start(generation);
    openai.resolveProvider({ provider: "openai" });
    openai.startInvocation();
    assert.ok(openai.finalize(cancelled));
    const configuration = recorder.start(generation);
    assert.ok(configuration.finalize(failed));
    const batched = recorder.start(evaluation);
    batched.resolveProvider({ provider: "groq", configuredModel: "openai/gpt-oss-20b" });
    for (let batchOrdinal = 1; batchOrdinal <= 5; batchOrdinal++) {
      batched.startInvocation({ batchOrdinal }).finish({ outcome: "succeeded" });
    }
    batched.startInvocation({ batchOrdinal: 6 });
    assert.ok(batched.finalize(settled));
    const blank = recorder.start({ ...evaluation, trigger: "initial_claim" });
    assert.ok(blank.finalize(settled));
    const writeFailure = recorder.start(evaluation);
    assert.ok(writeFailure.finalize({ outcome: "failed", terminalStage: "result_settlement",
      errorCategory: "persistence_failure", persistenceOutcome: "write_unconfirmed" }));
    const lost = recorder.start(evaluation);
    assert.ok(lost.finalize({ outcome: "failed", terminalStage: "result_settlement",
      errorCategory: "lost_claim", persistenceOutcome: "claim_lost" }));
    await recorder.shutdown();
    const ids = [groq, gemini, openai, configuration, batched, blank, writeFailure, lost].map(({ id }) => id);
    const rows = await collection.find({ _id: { $in: ids } }).toArray();
    assert.equal(rows.length, ids.length);
    assert.ok(rows.every(isAIOperationSnapshot));
    await Promise.all(rows.map((row) => new AIOperation(row).validate()));
    const byId = (handle) => rows.find(({ _id }) => _id === handle.id);
    assert.equal(byId(groq).configuredModel, "GPT-OSS 20B");
    assert.equal(byId(groq).invocations[0].inputTokens, 0);
    assert.equal(byId(groq).invocations[0].outputTokens, null);
    assert.equal(byId(gemini).configuredModel, null);
    assert.deepEqual(byId(gemini).invocations.map(({ applicationRetryOrdinal }) => applicationRetryOrdinal), [0, 1, 2]);
    assert.equal(byId(openai).invocations[0].sdkRetryObservability, "unknown");
    assert.equal(byId(openai).invocations[0].outcome, "unobserved");
    assert.equal(byId(configuration).outcome, "failed");
    assert.equal(byId(batched).invocationCapture, "truncated");
    assert.equal(byId(batched).invocations.length, 5);
    assert.equal(byId(blank).invocations.length, 0);
    assert.equal(byId(writeFailure).persistenceOutcome, "write_unconfirmed");
    assert.equal(byId(lost).persistenceOutcome, "claim_lost");
    assert.equal(diagnostics.filter(({ reason }) => reason === "invalid_metadata").length, 1);
    await assert.rejects(write({ ...snapshots().start, rawResponse: marker }),
      (error) => error.reason === "invalid_metadata" && !error.message.includes(marker));
    assert.doesNotMatch(JSON.stringify({ rows, diagnostics }), new RegExp(marker));
  });

  await t.test("queue and recorder capacity, terminal priority, dropped starts and repeated shutdown", async () => {
    const gate = Promise.withResolvers();
    const calls = [];
    const queue = createAIOperationQueue({
      maxQueued: 2, maxConcurrent: 2, writeTimeoutMs: 2000, shutdownTimeoutMs: 5000,
      repository: { async write(value, options) {
        calls.push(value);
        if (calls.length <= 2) await gate.promise;
        return repository.write(value, options);
      } },
    });
    queue.enqueue(snapshots().start);
    queue.enqueue(snapshots().start);
    await waitUntil(() => calls.length === 2);
    const dropped = snapshots();
    assert.ok(queue.enqueue(dropped.start));
    assert.ok(queue.enqueue(snapshots().start));
    assert.equal(queue.enqueue(snapshots().start), false);
    assert.ok(queue.enqueue(dropped.terminal));
    assert.deepEqual(queue.state(), { queued: 2, active: 2, closing: false });
    const draining = queue.shutdown();
    assert.equal(queue.shutdown(), draining);
    gate.resolve();
    await draining;
    assert.deepEqual(await collection.findOne({ _id: dropped.start._id }), dropped.terminal);
    assert.equal(calls.some((item) => item._id === dropped.start._id && item.outcome === "open"), false);
    assert.deepEqual(queue.state(), { queued: 0, active: 0, closing: true });
    const recorder = createAIOperationRecorder({ repository, maxActive: 1 });
    const operation = recorder.start(generation);
    assert.ok(operation.id);
    assert.equal(recorder.start(generation).id, null);
    assert.ok(operation.finalize(failed));
    await recorder.shutdown();
    assert.equal((await collection.findOne({ _id: operation.id })).outcome, "failed");
  });

  const faultCommands = ["1", "true"].includes(String(parsed.setParameter?.enableTestCommands));
  const skipFault = faultCommands ? false : "Disposable mongod needs --setParameter enableTestCommands=1";
  const failpoint = (mode, data) => admin.command({ configureFailPoint: "failCommand", mode, ...(data ? { data } : {}) });

  await t.test("instrumented HTTP workflows persist only admitted operations", { skip: skipFault }, async (sub) => {
    const businessApp = dbName + "_business";
    const secret = marker + "_jwt";
    const priorSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    sub.after(() => {
      if (priorSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = priorSecret;
    });
    const diagnostics = [];
    const admissions = [];
    const providerInputs = [];
    const dispatched = [];
    const terminalInputs = [];
    const queueSnapshots = [];
    const recorder = createAIOperationRecorder({
      repository: { write(snapshot, options) {
        queueSnapshots.push(snapshot);
        return repository.write(snapshot, options);
      } },
      emitDiagnostic: (event) => diagnostics.push(event),
      queueOptions: { writeTimeoutMs: 1000 } });
    const injectedRecorder = {
      start(metadata) {
        admissions.push(metadata);
        const operation = recorder.start(metadata);
        return {
          id: operation.id,
          resolveProvider(input) {
            providerInputs.push(input);
            return operation.resolveProvider(input);
          },
          startInvocation(input) {
            const capture = operation.startInvocation(input);
            return { ordinal: capture.ordinal, finish(result) {
              dispatched.push({ input, result });
              return capture.finish(result);
            } };
          },
          finalize(input) {
            terminalInputs.push(input);
            return operation.finalize(input);
          },
        };
      },
    };
    const baselineIds = new Set((await collection.find({}, { projection: { _id: 1 } }).toArray()).map(({ _id }) => _id));
    const records = async () => (await collection.find().toArray()).filter(({ _id }) => !baselineIds.has(_id));
    await mongoose.connect(uri.href, { ...driverOptions, appName: businessApp, autoCreate: false, autoIndex: false });
    sub.after(async () => {
      await recorder.shutdown();
      await mongoose.disconnect();
      await failpoint("off");
    });
    const { ObjectId } = mongoose.Types;
    const user = new ObjectId();
    const interview = new ObjectId();
    await User.collection.insertOne({ _id: user, role: "user", password: marker, name: marker, skills: [marker] });
    await Interview.collection.insertOne({ _id: interview, user, title: marker, category: "Technical", difficulty: "Intermediate" });
    const privateIds = [user, interview];
    async function makeSession({ count = 1, blank = false, evaluationStatus = "not-requested" } = {}) {
      const id = new ObjectId();
      const answers = Array.from({ length: count }, (_, index) => ({
        question: new ObjectId(), questionText: marker, referenceAnswerSnapshot: marker,
        category: "Technical", difficulty: "Intermediate", order: index + 1, answerText: blank ? "" : marker,
      }));
      privateIds.push(id, ...answers.map(({ question }) => question));
      await InterviewResult.collection.insertOne({ _id: id, user, interview, status: "completed", completedAt: new Date(),
        totalQuestions: count, evaluationStatus, evaluationAttemptCount: 0, answers });
      return id;
    }
    const preview = { questionText: marker, category: "Technical", difficulty: "Intermediate", expectedAnswer: marker };
    let generationCalls = 0;
    let retryGeneration = false;
    let failEvaluation = false;
    const model = marker + "_model";
    const client = { models: { async generateContent({ contents }) {
      if (contents.startsWith("Create exactly")) {
        generationCalls++;
        if (retryGeneration) {
          retryGeneration = false;
          throw Object.assign(new Error(marker), { status: 503, code: "UNAVAILABLE" });
        }
        return { text: JSON.stringify({ questions: [preview] }), usageMetadata: { promptTokenCount: 0, totalTokenCount: 7 } };
      }
      if (failEvaluation) throw Object.assign(new Error(marker), { status: 503, code: "UNAVAILABLE" });
      const data = JSON.parse(contents.split("\n").at(-1));
      return { text: JSON.stringify({ evaluations: data.map(({ questionId, rubric }) => ({
        questionId, dimensions: rubric.dimensions.map(({ key }) => ({ key, score: 80, rationale: marker })),
        strengths: [marker], weaknesses: [], missingConcepts: [], improvementSuggestions: [],
        suggestedImprovedAnswer: marker, isUnanswered: false,
      })) }), usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 0 } };
    } } };
    const providerFactory = async () => ({
      ...await createAIAdapter({ client, apiKey: marker, model, timeoutMs: 30000, sleepFn: async () => {} }),
      provider: "gemini", model, timeoutMs: 30000,
    });
    sub.mock.method(console, "info", () => {});
    sub.mock.method(console, "warn", () => {});
    const app = express();
    app.use(express.json());
    app.post("/interviews/:interviewId/generate-questions", authMiddleware, createGenerateQuestions({ recorder: injectedRecorder, providerFactory }));
    app.post("/disabled/:interviewId/generate-questions", authMiddleware, createGenerateQuestions({ providerFactory }));
    app.post("/mock-sessions/:sessionId/evaluation", authMiddleware, createEvaluateSession({ recorder: injectedRecorder, providerFactory }));
    app.post("/disabled/:sessionId/evaluation", authMiddleware, createEvaluateSession({ providerFactory }));
    app.use("/questions", questionRoutes);
    const server = createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    sub.after(() => new Promise((resolve) => server.close(resolve)));
    const token = signTestToken(secret, { userId: String(user), role: "user" });
    async function post(path, body, status, listener = server) {
      const response = await fetch("http://127.0.0.1:" + listener.address().port + path, {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const result = await response.json();
      assert.equal(response.status, status, path);
      return result;
    }
    const generate = (status = 200) => post(`/interviews/${interview}/generate-questions`, { count: 1 }, status);
    const evaluate = (id, status, retry = false) => post(`/mock-sessions/${id}/evaluation`, { retry }, status);
    const idle = () => waitUntil(() => recorder.state().queued === 0 && recorder.state().active === 0);
    await post(`/disabled/${interview}/generate-questions`, { count: 1 }, 200);
    await post(`/disabled/${await makeSession({ blank: true })}/evaluation`, { retry: false }, 200);
    assert.deepEqual(await records(), []);
    const generated = await generate();
    await idle();
    let rows = await records();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].httpStatus, 200);
    assert.equal(rows[0].invocations.length, 1);
    await post("/questions", { ...generated.questions[0], interview, order: 1 }, 201);
    assert.equal((await records()).length, 1);

    retryGeneration = true;
    await generate();
    await idle();
    rows = await records();
    assert.equal(rows.length, 2);
    const retried = rows.find(({ invocations }) => invocations.length === 2);
    assert.deepEqual(retried.invocations.map(({ outcome }) => outcome), ["failed", "succeeded"]);
    assert.equal(generationCalls, 4);

    const multi = await makeSession({ count: 12 });
    await evaluate(multi, 200);
    await evaluate(multi, 200);
    await evaluate(await makeSession({ evaluationStatus: "pending" }), 202);
    await idle();
    rows = await records();
    assert.equal(rows.length, 3);
    const multiRow = rows.find(({ operationType }) => operationType === "answer_evaluation");
    assert.equal(multiRow.persistenceOutcome, "completion_confirmed");
    assert.deepEqual(multiRow.invocations.map(({ batchOrdinal }) => batchOrdinal), [1, 2]);

    const retryId = await makeSession();
    failEvaluation = true;
    await evaluate(retryId, 502);
    failEvaluation = false;
    await evaluate(retryId, 200, true);
    await evaluate(await makeSession({ blank: true }), 200);
    await idle();
    rows = await records();
    assert.equal(rows.length, 6);
    const retry = rows.find(({ trigger }) => trigger === "explicit_retry");
    const providerFailure = rows.find(({ errorCategory }) => errorCategory === "provider_unavailable");
    assert.notEqual(retry._id, providerFailure._id);
    assert.equal(providerFailure.persistenceOutcome, "failure_confirmed");
    assert.equal(retry.persistenceOutcome, "completion_confirmed");
    assert.ok(rows.some(({ outcome, invocations }) => outcome === "succeeded" && invocations.length === 0));

    const unsettled = await makeSession({ blank: true });
    try {
      // A collection validator rejects both attempted terminal states while leaving the pending claim eligible.
      await db.command({ collMod: InterviewResult.collection.name, validator: { evaluationStatus: { $nin: ["completed", "failed"] } } });
      await evaluate(unsettled, 500);
      assert.equal((await InterviewResult.collection.findOne({ _id: unsettled })).evaluationStatus, "pending");
    } finally {
      await db.command({ collMod: InterviewResult.collection.name, validator: {} });
    }
    await idle();
    rows = await records();
    assert.equal(rows.length, 7);
    const uncertain = rows.find(({ persistenceOutcome }) => persistenceOutcome === "write_unconfirmed");
    assert.equal(uncertain.errorCategory, "persistence_failure");

    try {
      await failpoint("alwaysOn", { appName, failCommands: ["update"], errorCode: 2 });
      await generate();
      const settled = await makeSession();
      await evaluate(settled, 200);
      assert.equal((await InterviewResult.collection.findOne({ _id: settled })).evaluationStatus, "completed");
      await idle();
      assert.equal((await records()).length, 7);
      assert.ok(diagnostics.some(({ reason }) => reason === "persistence_failure"));
    } finally { await failpoint("off"); }
    for (const operation of rows) {
      assert.ok(isAIOperationSnapshot(operation));
      assert.equal(operation.configuredModel, null);
    }
    assert.equal(admissions.length, 9);
    assert.equal(terminalInputs.length, 9);
    assert.equal(dispatched.length, 9);
    for (const input of providerInputs) assert.deepEqual(input, { provider: "gemini", configuredModel: null });
    for (const input of admissions) assert.deepEqual(Object.keys(input).sort(), ["operationType", "trigger"]);
    for (const { input, result } of dispatched) {
      assert.deepEqual(Object.keys(input).sort(), ["applicationRetryOrdinal", "batchOrdinal"]);
      assert.ok(Object.keys(result).every((key) =>
        ["outcome", "errorCategory", "upstreamHttpStatus", "inputTokens", "outputTokens", "totalTokens"].includes(key)));
    }
    assert.ok(queueSnapshots.every(isAIOperationSnapshot));
    for (const value of [marker, token, ...privateIds.map(String)]) {
      assert.equal(JSON.stringify({ admissions, dispatched, terminalInputs, queueSnapshots, rows, diagnostics }).includes(value), false);
    }
    assert.deepEqual((await collection.indexes()).map(({ name }) => name), ["_id_"]);

    await sub.test("runtime opt-in through the application reuses its connection and preserves workflow outcomes", async (t) => {
      const connection = mongoose.connection;
      const originalClient = connection.getClient();
      const originalConnections = mongoose.connections.slice();
      const runtimeDiagnostics = [];
      const runtime = createTelemetryRecorder({ connection, env: { AI_TELEMETRY_ENABLED: "true" },
        emitDiagnostic: (event) => runtimeDiagnostics.push(event) });
      const disabled = createTelemetryRecorder({ connection, env: {} });
      const open = async (recorder) => {
        const listener = createServer(createApp({ recorder, providerFactory }));
        await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
        return listener;
      };
      const enabledServer = await open(runtime);
      const disabledServer = await open(disabled);
      const shutdown = createServerShutdown({ server: enabledServer, recorder: runtime, disconnect: async () => {} });
      t.after(async () => {
        await shutdown();
        await new Promise((resolve) => disabledServer.close(resolve));
      });
      const generationPath = `/api/interviews/${interview}/generate-questions`;
      const evaluationPath = (id) => `/api/mock-sessions/${id}/evaluation`;
      const count = (await records()).length;
      await post(generationPath, { count: 1 }, 200, disabledServer);
      await post(evaluationPath(await makeSession({ blank: true })), { retry: false }, 200, disabledServer);
      assert.equal((await records()).length, count);
      await post(generationPath, { count: 1 }, 200, enabledServer);
      await post(evaluationPath(await makeSession({ count: 12 })), { retry: false }, 200, enabledServer);
      const runtimeIdle = () => waitUntil(() => runtime.state().queued === 0 && runtime.state().active === 0);
      await runtimeIdle();
      const recorded = (await records()).filter(({ _id }) => !rows.some((row) => row._id === _id));
      assert.equal(recorded.length, 2);
      assert.ok(recorded.every(isAIOperationSnapshot));
      assert.equal(recorded.find(({ operationType }) => operationType === "question_generation").invocations.length, 1);
      assert.equal(recorded.find(({ operationType }) => operationType === "answer_evaluation").invocations.length, 2);
      try {
        await failpoint("alwaysOn", { appName: businessApp, failCommands: ["update"], errorCode: 2 });
        await post(generationPath, { count: 1 }, 200, enabledServer);
        const session = await makeSession();
        await post(evaluationPath(session), { retry: false }, 200, enabledServer);
        assert.equal((await InterviewResult.collection.findOne({ _id: session })).evaluationStatus, "completed");
        await runtimeIdle();
        assert.equal((await records()).length, count + 2);
        assert.ok(runtimeDiagnostics.some(({ reason }) => reason === "persistence_failure"));
      } finally { await failpoint("off"); }
      for (const privateValue of [marker, token, ...privateIds.map(String)]) {
        assert.equal(JSON.stringify({ recorded, runtimeDiagnostics }).includes(privateValue), false);
      }
      assert.equal(connection.getClient(), originalClient);
      assert.deepEqual(mongoose.connections, originalConnections);
      assert.deepEqual((await collection.indexes()).map(({ name }) => name), ["_id_"]);
      const begin = performance.now();
      const completed = shutdown();
      assert.equal(shutdown(), completed);
      await completed;
      assert.ok(performance.now() - begin < 1000);
      assert.equal(enabledServer.listening, false);
    });
  });

  await t.test("unavailable connection and real server selection timeout are bounded", async (sub) => {
    const unavailable = createAIOperationRepository({ enabled: true, connection: { readyState: 0 } });
    await assert.rejects(unavailable.write(snapshots().start), { reason: "persistence_failure", retryable: true });
    // An incompatible replica-set name makes the isolated standalone ineligible for selection.
    const unselectable = new mongoose.mongo.MongoClient(uri.href, {
      replicaSet: "a7_telemetry_test_nonexistent", serverSelectionTimeoutMS: 125,
    });
    try {
      const start = performance.now();
      await assert.rejects(unselectable.connect(), { name: "MongoServerSelectionError" });
      sub.diagnostic("driver selection with no eligible server settled in " + Math.round(performance.now() - start) + " ms (125 ms configured)");
    } finally { await unselectable.close(); }
  });

  await t.test("driver command and pool checkout budgets, retry, queue deadline and shutdown", { skip: skipFault }, async (sub) => {
    const poolName = dbName + "_pool";
    const limited = new mongoose.mongo.MongoClient(uri.href, { ...driverOptions, appName: poolName, maxPoolSize: 1 });
    await limited.connect();
    const limitedRepository = createAIOperationRepository({ enabled: true, connection: { readyState: 1, db: limited.db(dbName) } });
    let occupying;
    try {
      await failpoint({ times: 1 }, { appName: poolName, failCommands: ["update"], blockConnection: true, blockTimeMS: 750 });
      let sent = false;
      limited.on("commandStarted", ({ commandName }) => { if (commandName === "update") sent = true; });
      occupying = limitedRepository.write(snapshots().start, { timeoutMs: 2000 });
      // Observe eventual failure even if another assertion interrupts this test.
      void occupying.catch(() => {});
      await waitUntil(() => sent);
      const checkoutStart = performance.now();
      await assert.rejects(limitedRepository.write(snapshots().start, { timeoutMs: 125 }), { reason: "write_deadline" });
      sub.diagnostic("pool checkout settled in " + Math.round(performance.now() - checkoutStart) + " ms (125 ms budget)");
      await occupying;

      await failpoint({ times: 1 }, { appName, failCommands: ["update"], blockConnection: true, blockTimeMS: 600 });
      const delayed = snapshots().terminal;
      const started = performance.now();
      await assert.rejects(repository.write(delayed, { timeoutMs: 125 }), { reason: "write_deadline" });
      sub.diagnostic("delayed update settled in " + Math.round(performance.now() - started) + " ms (125 ms budget)");
      assert.ok(["written", "duplicate"].includes(await write(delayed)));
      assert.deepEqual(await collection.findOne({ _id: delayed._id }), delayed);

      await failpoint({ times: 1 }, { appName, failCommands: ["update"], closeConnection: true });
      const events = [];
      const retry = snapshots().terminal;
      const attempts = [];
      const queue = createAIOperationQueue({ writeTimeoutMs: 250, report: (_stage, reason) => events.push(reason),
        repository: { write(record, options) { attempts.push(record._id); return repository.write(record, options); } } });
      queue.enqueue(retry);
      await waitUntil(() => queue.state().queued === 0 && queue.state().active === 0);
      assert.deepEqual(await collection.findOne({ _id: retry._id }), retry);
      assert.deepEqual(events, ["persistence_failure"]);
      assert.deepEqual(attempts, [retry._id, retry._id]);
      await queue.shutdown();

      const gate = Promise.withResolvers();
      const attempted = [];
      const guarded = createAIOperationQueue({ maxConcurrent: 2, maxQueued: 1, writeTimeoutMs: 250, shutdownTimeoutMs: 350,
        repository: { async write(record, options) {
          attempted.push(options.signal);
          try { return await repository.write(record, options); } finally { await gate.promise; }
        } } });
      try {
        guarded.enqueue(snapshots().start);
        await waitUntil(() => attempted.length === 1);
        guarded.enqueue(snapshots().start);
        await waitUntil(() => attempted.length === 2);
        guarded.enqueue(snapshots().start);
        await waitUntil(() => attempted.every((signal) => signal.aborted));
        assert.equal(guarded.state().active, 2);
        assert.equal(attempted.length, 2);
        const shutdownStarted = performance.now();
        const drained = await guarded.shutdown();
        sub.diagnostic("shutdown returned in " + Math.round(performance.now() - shutdownStarted) + " ms (350 ms budget)");
        assert.deepEqual(drained, { queued: 0, active: 2, closing: true });
      } finally { gate.resolve(); await guarded.shutdown(); }
      await waitUntil(() => guarded.state().active === 0);
      assert.equal(attempted.length, 2);
    } finally {
      await failpoint("off");
      await limited.close();
    }
  });

  await t.test("write-concern ambiguity preserves a committed terminal and reconciles by UUID", { skip: skipFault }, async () => {
    const { terminal, start } = snapshots();
    try {
      await failpoint({ times: 1 }, { appName, failCommands: ["update"], writeConcernError: { code: 64, errmsg: marker } });
      let observed;
      await assert.rejects(write(terminal), (error) => {
        observed = error;
        return error instanceof TelemetryWriteError && !error.message.includes(marker);
      });
      assert.deepEqual(await collection.findOne({ _id: start._id }), terminal);
      assert.equal(observed.retryable, true);
      assert.equal(await write(terminal), "duplicate");
      assert.equal(await write(start), "duplicate");
      assert.deepEqual(await collection.findOne({ _id: start._id }), terminal);
    } finally { await failpoint("off"); }
  });

  await t.test("disposable TTL deletes expired telemetry asynchronously without changing read visibility or live writes", {
    timeout: 95000,
  }, async (sub) => {
    // Use a new database on the standalone already identified by PID, port, and dbpath.
    const ttlUri = new URL(uri);
    ttlUri.pathname = "/" + dbName + "_ttl";
    const ttlDb = client.db(ttlUri.pathname.slice(1));
    assert.deepEqual(await ttlDb.listCollections().toArray(), []);
    sub.after(async () => {
      try { await mongoose.disconnect(); }
      finally { await ttlDb.dropDatabase(); }
    });
    await mongoose.connect(ttlUri.href, { ...driverOptions, autoCreate: false, autoIndex: false });
    const ttlCollection = await ttlDb.createCollection("ai_operations");
    const ttlRepository = createAIOperationRepository({ enabled: true, connection: mongoose.connection });
    const dayMs = 86_400_000;
    const retentionMs = 90 * dayMs;
    const detail = (id) => getAIMonitoringDetails(id, parseAIMonitoringQuery("", "detail"));
    const hiddenWindow = (date) => new URLSearchParams({
      from: new Date(+date - dayMs).toISOString(),
      to: new Date(+date + dayMs).toISOString(),
    }).toString();

    async function record(admittedAt) {
      let wallTime = admittedAt;
      const recorder = createAIOperationRecorder({ repository: ttlRepository, wallClock: () => wallTime });
      try {
        const operation = recorder.start(generation);
        await waitUntil(() => recorder.state().queued === 0 && recorder.state().active === 0);
        const admission = await ttlCollection.findOne({ _id: operation.id });
        assert.equal(admission.outcome, "open");
        assert.equal(+admission.expiresAt, +admittedAt + retentionMs);
        wallTime = new Date(+admittedAt + 10);
        assert.ok(operation.finalize(failed));
        await recorder.shutdown();
        const terminal = await ttlCollection.findOne({ _id: operation.id });
        assert.equal(terminal.outcome, "failed");
        assert.deepEqual(terminal.expiresAt, admission.expiresAt);
        assert.ok(isAIOperationSnapshot(terminal));
        return terminal;
      } finally { await recorder.shutdown(); }
    }

    const old = await record(new Date(Date.now() - 91 * dayMs));
    const live = await record(new Date());
    assert.equal((await ttlCollection.indexes()).some((index) => Object.hasOwn(index, "expireAfterSeconds")), false);
    assert.equal(await detail(old._id), null);
    assert.equal((await getAIMonitoringHistory(parseAIMonitoringQuery(hiddenWindow(old.startedAt), "history"))).operations.length, 0);
    assert.equal((await detail(live._id)).operation.id, live._id);

    const name = await ttlCollection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    const index = (await ttlCollection.indexes()).find((entry) => entry.name === name);
    assert.deepEqual(index.key, { expiresAt: 1 });
    assert.equal(index.expireAfterSeconds, 0);
    const soon = await record(new Date(Date.now() - retentionMs + 2500));
    assert.equal((await detail(soon._id)).operation.id, soon._id);
    await delay(Math.max(0, +soon.expiresAt - Date.now()) + 20);
    assert.equal(await detail(soon._id), null);
    assert.ok(await ttlCollection.findOne({ _id: soon._id }), "Read-time expiry precedes physical TTL deletion");
    const observedAt = performance.now();
    const during = await record(new Date());
    const idFilter = { _id: { $in: [old._id, soon._id] } };
    while (await ttlCollection.countDocuments(idFilter)) {
      assert.ok(performance.now() - observedAt < 85000, "Default TTL monitor did not delete expired telemetry");
      const summary = await getAIMonitoringSummary(parseAIMonitoringQuery("", "summary"));
      assert.equal(summary.operations.recorded, 2);
      await delay(500);
    }
    assert.equal(await detail(soon._id), null);
    assert.equal(await ttlCollection.countDocuments(), 2);
    assert.deepEqual(await ttlCollection.findOne({ _id: live._id }), live);
    assert.deepEqual(await ttlCollection.findOne({ _id: during._id }), during);
    sub.diagnostic("Observed asynchronous TTL deletion after " + Math.round(performance.now() - observedAt) + " ms of polling.");
  });
});
