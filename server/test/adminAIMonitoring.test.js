import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import test from "node:test";
import express from "express";
import mongoose from "mongoose";
import User from "../models/User.js";
import adminRoutes from "../routes/adminRoutes.js";
import { buildAIMonitoringHistoryPipeline, buildAIMonitoringSummaryPipeline,
  parseAIMonitoringQuery, safeTokenTotal } from "../services/adminAIMonitoringService.js";
import { signTestToken } from "./fixtures/authToken.js";

const day = 86400000;
const marker = "PRIVATE_AI_MONITORING_MARKER";
const uriText = process.env.AI_TELEMETRY_TEST_URI;
const uuid = (n) => "00000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const windowQuery = (from, to) => new URLSearchParams({ from: from.toISOString(), to: to.toISOString() }).toString();
const observation = new Date("2020-10-08T12:00:00.000Z");

test("monitoring query validates UTC windows, supported filters and offset bounds", () => {
  const parse = (query, kind = "history") => parseAIMonitoringQuery(query, kind, observation);
  assert.equal(+parse("").from, +observation - 7 * day);
  assert.equal(+parse("").to, +observation);
  assert.equal(parse("page=101&limit=100").page, 101);
  assert.ok(parse(windowQuery(new Date(+observation - 31 * day), observation)));
  assert.equal(+parse(windowQuery(new Date(+observation - 91 * day), new Date(+observation - 89 * day))).effectiveFrom,
    +observation - 90 * day);
  for (const query of ["from=x", "to=x", "provider=null", "operationType=generate", "outcome=open", "terminalStage=raw",
    "errorCategory=private", "page=102&limit=100", "page=1&%70age=2", "page=0", "limit=101", "limit=1.5",
    "provider=openai&provider=groq", "unknown=x", "from=%", "from=2020-09-31T12%3A00%3A00.000Z&to=2020-10-08T12%3A00%3A00.000Z",
    windowQuery(new Date(+observation - 32 * day), observation), windowQuery(observation, observation),
    windowQuery(observation, new Date(+observation + 1))]) assert.equal(parse(query), null, query);
  assert.equal(parse("page=1", "summary"), null);
  assert.equal(parse("provider=groq", "detail"), null);
});

test("monitoring token totals preserve zero and withhold precision overflow", () => {
  const decimal = mongoose.mongo.BSON.Decimal128.fromString;
  assert.equal(safeTokenTotal(decimal("0")), 0);
  assert.equal(safeTokenTotal(decimal("9007199254740991")), Number.MAX_SAFE_INTEGER);
  assert.equal(safeTokenTotal(decimal("9007199254740992")), null);
  assert.equal(safeTokenTotal(9_007_199_254_740_993n), null);
});

async function isolatedDatabase(t) {
  const uri = new URL(uriText);
  assert.equal(uri.protocol, "mongodb:");
  assert.equal(uri.hostname, "127.0.0.1");
  assert.equal(uri.username + uri.password + uri.search + uri.hash, "");
  assert.ok(Number(uri.port) >= 1024 && Number(uri.port) !== 27017);
  assert.match(uri.pathname, /^\/a7_telemetry_test_[a-f0-9]{8,24}$/);
  const pid = Number(process.env.AI_TELEMETRY_TEST_PID);
  const path = process.env.AI_TELEMETRY_TEST_DBPATH ?? "";
  assert.ok(Number.isSafeInteger(pid) && pid > 0 && isAbsolute(path));
  assert.equal(basename(path), "db");
  assert.match(basename(dirname(path)), /^\.a7-mongo-[a-f0-9]{32}$/);
  uri.pathname += "_monitoring_" + randomUUID().replaceAll("-", "").slice(0, 8);
  const appName = uri.pathname.slice(1);
  await mongoose.connect(uri.href, { appName, directConnection: true, serverSelectionTimeoutMS: 1000,
    autoCreate: false, autoIndex: false, monitorCommands: true, retryReads: false });
  const db = mongoose.connection.db;
  const admin = db.admin();
  let verified = false;
  t.after(async () => {
    try { if (verified) await db.dropDatabase(); }
    finally { await mongoose.disconnect(); }
  });
  const hello = await admin.command({ hello: 1 });
  const { parsed } = await admin.command({ getCmdLineOpts: 1 });
  assert.equal(hello.setName, undefined);
  assert.notEqual(hello.msg, "isdbgrid");
  assert.equal(Number((await admin.command({ serverStatus: 1 })).pid), pid);
  assert.equal(resolve(parsed.storage.dbPath), resolve(path));
  assert.equal(parsed.net.bindIp, "127.0.0.1");
  assert.equal(Number(parsed.net.port), Number(uri.port));
  assert.deepEqual(await db.listCollections().toArray(), []);
  verified = true;
  return { db, admin, appName, failpoints: ["true", "1"].includes(String(parsed.setParameter?.enableTestCommands)) };
}

function row(n, startedAt, patch = {}) {
  return { _id: uuid(n), schemaVersion: 1, operationType: "question_generation", trigger: "generate", outcome: "succeeded",
    startedAt, expiresAt: new Date(+startedAt + 90 * day), completedAt: new Date(+startedAt + 1),
    terminalStage: "preview_response", durationMs: 0, invocationCapture: "complete", provider: "gemini", invocations: [], ...patch };
}

function invocation(parent, patch = {}) {
  return { provider: parent.provider, startedAt: parent.startedAt, invocationOrdinal: 1, applicationRetryOrdinal: 0,
    outcome: "succeeded", durationMs: 0, inputTokens: 0, ...patch };
}

test("administrator monitoring HTTP and query plans on disposable MongoDB", { skip: !uriText }, async (t) => {
  const { db, admin, appName, failpoints } = await isolatedDatabase(t);
  const secret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = marker;
  const owner = new mongoose.Types.ObjectId();
  const normal = new mongoose.Types.ObjectId();
  await User.collection.insertMany([{ _id: owner, role: "admin" }, { _id: normal, role: "user" }]);
  const token = signTestToken(marker, { userId: String(owner), role: "user" });
  const ordinary = signTestToken(marker, { userId: String(normal), role: "admin" });
  const app = express();
  app.use("/api/admin", adminRoutes);
  app.use((_req, res) => res.status(404).json({ success: false }));
  const server = createServer(app);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => {
    if (secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secret;
    await new Promise((done) => server.close(done));
  });
  t.mock.method(console, "error", () => {});
  const reads = [];
  const writes = [];
  mongoose.connection.getClient().on("commandStarted", ({ commandName, command }) => {
    if (command.aggregate === "ai_operations" || command.filter?.name === "ai_operations") reads.push(commandName);
    if (["create", "createIndexes", "insert", "update", "delete", "findAndModify"].includes(commandName)) writes.push(commandName);
  });
  async function get(path, expected, bearer = token, method = "GET") {
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/admin/ai-monitoring" + path, {
      method, headers: bearer ? { authorization: "Bearer " + bearer } : {},
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(response.status, expected, path);
    assert.equal(body.success, expected === 200);
    for (const privateValue of [marker, token, String(owner), String(normal)]) assert.ok(!JSON.stringify(body).includes(privateValue));
    return body.data;
  }
  for (const path of ["/summary", "/operations", "/operations/" + uuid(1)]) {
    await get(path, 401, null);
    await get(path, 401, "invalid");
    await get(path, 403, ordinary);
  }
  for (const path of ["/operations/" + uuid(171).toUpperCase(), "/operations/%ZZ", "/operations/" + uuid(1) + "?page=1",
    "/summary?provider=groq&provider=groq"]) await get(path, 400);
  assert.deepEqual(reads, []);
  for (const path of ["/summary", "/operations", "/operations/" + uuid(1)]) await get(path, 503);
  assert.deepEqual(writes, []);
  assert.equal(await db.listCollections({ name: "ai_operations" }).hasNext(), false);
  const collection = await db.createCollection("ai_operations");
  const empty = await get("/summary", 200);
  assert.equal(empty.coverage.generatedAt, empty.window.requested.to);
  assert.equal(empty.coverage.collectionStartedAt, null);
  assert.equal(empty.operations.successRate, null);
  assert.equal(empty.duration.p95Ms, null);
  assert.equal(empty.usage.total.coverageRate, null);
  assert.equal(empty.byOperationType.length, 2);
  assert.equal(empty.byProvider.length, 3);
  assert.deepEqual((await get("/operations", 200)).pagination, { page: 1, limit: 25, totalRecords: 0, totalPages: 0 });
  await get("/operations/" + uuid(1), 404);
  const at = new Date(Date.now() - day);
  const success = row(1, at, { configuredModel: marker, userId: marker, prompt: marker });
  success.invocations = [
    invocation(success, { outcome: "failed", errorCategory: "provider_unavailable", providerPayload: marker }),
    invocation(success, { invocationOrdinal: 2, applicationRetryOrdinal: 1, outputTokens: 8, totalTokens: 9 }),
  ];
  const failure = row(2, at, { operationType: "answer_evaluation", trigger: "explicit_retry", outcome: "failed",
    provider: "openai", terminalStage: "result_settlement", errorCategory: "persistence_failure", durationMs: 20,
    persistenceOutcome: "write_unconfirmed", invocationCapture: "truncated", configuredModel: "GPT-OSS 20B" });
  failure.invocations = [invocation(failure, { batchOrdinal: 1, inputTokens: -1, outputTokens: 0.5, totalTokens: 1e10,
    sdkRetryObservability: marker, upstreamHttpStatus: [marker] })];
  const cancelled = row(3, at, { outcome: "cancelled", provider: "groq", configuredModel: "GPT-OSS 20B", durationMs: 10 });
  cancelled.invocations = [invocation(cancelled, { outcome: "unobserved", inputTokens: null, configuredModel: "GPT-OSS 20B" })];
  await collection.insertMany([success, failure, cancelled,
    row(4, new Date(Date.now() - 20000), { outcome: "open", provider: null }),
    row(5, new Date(Date.now() - 1801000), { outcome: "open", provider: null }),
    row(6, at, { expiresAt: new Date(Date.now() - 1) }),
    row(7, at, { outcome: [marker, "failed"] }),
    row(8, at, { _id: uuid(8) + "\n" })]);
  writes.length = 0;
  const summary = await get("/summary", 200);
  assert.deepEqual(summary.operations, { recorded: 5, succeeded: 1, failed: 1, cancelled: 1, incomplete: 1, inProgress: 1, successRate: 0.5 });
  assert.deepEqual(summary.duration, { sampleCount: 3, averageMs: 10, p50Ms: 10, p95Ms: 20 });
  assert.deepEqual(summary.invocations, { observed: 4, succeeded: 2, failed: 1, cancelled: 0, unobserved: 1,
    observedApplicationRetries: 1, observedSuccessRate: 2 / 3, truncatedOperationCount: 1, lastObservedAt: at.toISOString() });
  assert.deepEqual(summary.usage, { input: { tokens: 0, knownInvocations: 2, coverageRate: 0.5 },
    output: { tokens: 8, knownInvocations: 1, coverageRate: 0.25 }, total: { tokens: 9, knownInvocations: 1, coverageRate: 0.25 } });
  assert.deepEqual(summary.operationErrors, [{ stage: "result_settlement", category: "persistence_failure", count: 1 }]);
  assert.deepEqual(summary.providerErrors, [{ provider: "gemini", category: "provider_unavailable", count: 1 }]);
  assert.equal(summary.byOperationType[1].operations.failed, 1);
  assert.equal(summary.byProvider[1].usage.input.tokens, null);
  assert.equal((await get("/summary?provider=unresolved", 200)).operations.recorded, 2);
  const filtered = await get("/operations?operationType=answer_evaluation&provider=openai&outcome=failed&terminalStage=result_settlement&errorCategory=persistence_failure", 200);
  assert.equal(filtered.pagination.totalRecords, 1);
  assert.equal(filtered.operations[0].id, uuid(2));
  const second = await get("/operations?page=2&limit=2", 200);
  assert.deepEqual(second.operations.map(({ id }) => id), [uuid(3), uuid(2)]);
  assert.ok(second.operations.every((item) => !Object.hasOwn(item, "invocations")));
  const outside = await get("/operations?page=4&limit=2", 200);
  assert.deepEqual(outside.pagination, { page: 4, limit: 2, totalRecords: 5, totalPages: 3 });
  assert.deepEqual(outside.operations, []);
  assert.equal((await get("/operations?" + windowQuery(at, new Date(+at + 1)), 200)).pagination.totalRecords, 3);
  assert.equal((await get("/operations?" + windowQuery(new Date(+at - 1), at), 200)).pagination.totalRecords, 0);
  const old = windowQuery(new Date(Date.now() - 100 * day), new Date(Date.now() - 99 * day));
  assert.equal((await get("/summary?" + old, 200)).window.effective, null);
  await get("/operations/" + uuid(6), 404);
  const { operation } = await get("/operations/" + uuid(2), 200);
  assert.equal(operation.configuredModel, null);
  assert.equal(operation.invocationCapture, "truncated");
  assert.equal(operation.invocations[0].sdkRetryObservability, "unknown");
  for (const field of ["inputTokens", "outputTokens", "totalTokens", "upstreamHttpStatus"]) assert.equal(operation.invocations[0][field], null);
  assert.equal((await get("/operations/" + uuid(3), 200)).operation.invocations[0].configuredModel, "GPT-OSS 20B");
  for (const outcome of ["in_progress", "incomplete"]) {
    const { operations } = await get("/operations?outcome=" + outcome, 200);
    assert.equal(operations[0].outcome, outcome);
    for (const field of ["completedAt", "durationMs", "observedInvocationCount"]) assert.equal(operations[0][field], null);
  }
  await get("/summary", 404, token, "POST");
  assert.deepEqual(writes, []);
  assert.equal((await collection.findOne({ _id: uuid(5) })).outcome, "open");
  const cutoff = +observation - 1800000;
  const retained = +observation - 90 * day;
  await collection.insertMany([row(100, new Date(cutoff), { outcome: "open" }),
    row(101, new Date(cutoff + 1), { outcome: "open" }),
    row(102, new Date(retained), { expiresAt: new Date(+observation + 1) }),
    row(103, new Date(retained - 1), { expiresAt: new Date(+observation + 1) }),
    row(104, new Date(retained + 1), { expiresAt: observation })]);
  const readAt = async (raw) => (await collection.aggregate(
    buildAIMonitoringHistoryPipeline(parseAIMonitoringQuery(raw, "history", observation)),
  ).next()).rows.map(({ _id }) => _id);
  assert.deepEqual(await readAt("outcome=incomplete"), [uuid(100)]);
  assert.deepEqual(await readAt("outcome=in_progress"), [uuid(101)]);
  assert.deepEqual(await readAt(windowQuery(new Date(retained - day), new Date(retained + day))), [uuid(102)]);
  await collection.updateOne({ _id: uuid(100) }, { $set: { outcome: "failed", terminalStage: "configuration", errorCategory: "configuration" } });
  assert.deepEqual(await readAt("outcome=incomplete"), []);

  await t.test("database failures use safe envelopes", { skip: !failpoints }, async () => {
    const fail = (mode, errorCode) => admin.command({ configureFailPoint: "failCommand", mode,
      data: { appName, failCommands: ["aggregate"], errorCode } });
    try {
      await fail({ times: 1 }, 50);
      await get("/summary", 503);
      await fail({ times: 1 }, 2);
      await get("/operations", 500);
    } finally { await fail("off", 2); }
  });

  await t.test("benchmarks 25,000 operations with and without a temporary compound index", async (t) => {
    const size = 25000;
    const anchor = Date.now();
    for (let offset = 0; offset < size; offset += 1000) {
      await collection.insertMany(Array.from({ length: 1000 }, (_, index) => {
        const n = offset + index;
        const evaluation = n % 4 === 0;
        const operation = row(n + 1000, new Date(anchor - (n % 30 + 1) * day - n), { durationMs: n,
          provider: ["gemini", "openai", "groq"][n % 3], ...(evaluation ? { operationType: "answer_evaluation",
            trigger: "initial_claim", terminalStage: "result_settlement", persistenceOutcome: "completion_confirmed" } : {}) });
        operation.invocations = Array.from({ length: evaluation ? n % 5 + 1 : 1 }, (_, batch) => invocation(operation, {
          invocationOrdinal: batch + 1, batchOrdinal: evaluation ? batch + 1 : null, inputTokens: n, outputTokens: 0, totalTokens: n,
        }));
        return operation;
      }));
    }
    const filter = "provider=gemini&outcome=succeeded&page=2&limit=25";
    const history = buildAIMonitoringHistoryPipeline(parseAIMonitoringQuery(filter, "history"));
    const summary = buildAIMonitoringSummaryPipeline(parseAIMonitoringQuery("", "summary"));
    async function measure(path, pipeline, indexed) {
      const explained = await collection.aggregate(pipeline, { maxTimeMS: 3000, allowDiskUse: false,
        collation: { locale: "simple" } }).explain("executionStats");
      const cursor = explained.stages?.find((item) => item.$cursor)?.$cursor ?? explained;
      if (indexed) assert.match(JSON.stringify(cursor.queryPlanner.winningPlan), /monitoring_test_start_id/);
      const started = performance.now();
      const result = await get(path, 200);
      t.diagnostic(`index=${indexed} ${path.split("?")[0]} ${Math.round(performance.now() - started)}ms docs=${cursor.executionStats.totalDocsExamined}`);
      const { coverage: _coverage, window: _window, ...metrics } = result;
      return metrics;
    }
    const before = [await measure("/operations?" + filter, history, false), await measure("/summary", summary, false)];
    await collection.createIndex({ startedAt: -1, _id: -1 }, { name: "monitoring_test_start_id" });
    const after = [await measure("/operations?" + filter, history, true), await measure("/summary", summary, true)];
    assert.deepEqual(after, before);
    assert.equal(after[0].operations.length, 25);
    assert.ok(after[1].duration.p95Ms > after[1].duration.p50Ms && after[1].usage.total.tokens > 0);
    const end = new Date();
    const start = performance.now();
    const broad = await get("/summary?" + windowQuery(new Date(+end - 31 * day), end), 200);
    assert.equal(broad.duration.sampleCount, size + 3);
    t.diagnostic(`31-day indexed summary ${Math.round(performance.now() - start)}ms`);
  });
});
