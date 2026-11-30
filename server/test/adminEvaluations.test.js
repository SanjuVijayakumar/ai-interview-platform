import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import express from "express";
import mongoose from "mongoose";
import adminRoutes from "../routes/adminRoutes.js";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import User from "../models/User.js";
import { adminEvaluationsPipeline, parseAdminEvaluationsQuery } from "../services/adminEvaluationsService.js";
import { signTestToken } from "./fixtures/authToken.js";

const root = "/api/admin/evaluations";
const oid = (value) => new mongoose.Types.ObjectId(value.toString(16).padStart(24, "0"));
const secret = "synthetic-administrator-evaluation-test-secret";
const date = new Date("2026-10-02T00:00:00.000Z");

async function mount(t) {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  const app = express();
  app.use("/api/admin", adminRoutes);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
    await new Promise((resolve) => server.close(resolve));
  });
  return async (suffix = "", token) => {
    const response = await fetch("http://127.0.0.1:" + server.address().port + root + suffix,
      { headers: token ? { Authorization: "Bearer " + token } : {} });
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  };
}

const tokenFor = (id) => signTestToken(secret, { userId: String(id), role: "user" });

test("evaluation query validation is strict and preserves zero", () => {
  for (const query of ["page=0", "page=102&limit=100", "limit=101", "page=1&page=2", "search=%ZZ", "search=%00",
    "search=" + "x".repeat(101), "minScore=1e2", "minScore=-1", "minScore=101", "minScore=10&maxScore=9",
    "maxScore=", "maxScore=NaN", "maxScore=0x10", "maxScore=100.00000000000000001",
    "minScore=0.0000000000000000001&maxScore=0", "evaluationStatus=queued", "performanceRating=poor",
    "interviewId=bad", "userId=bad", "userId[$ne]=x", "$where=x", "sortBy=private", "sortOrder=a", "role=admin"]) {
    assert.equal(parseAdminEvaluationsQuery(query), null, query);
  }
  assert.equal(parseAdminEvaluationsQuery("page=101&limit=100&minScore=0&maxScore=100").minScore, 0);
});

test("evaluation routes authorize with the current account and sanitize invalid requests and database failures", async (t) => {
  let role = "user";
  const actor = oid(1);
  t.mock.method(User, "findById", () => ({ select() { return this; }, async lean() { return { _id: actor, role }; } }));
  let failure = { code: 50, message: "private database error" };
  const reads = t.mock.method(InterviewResult, "aggregate", () => ({
    option() { return this; }, async exec() { throw failure; },
  }));
  t.mock.method(console, "error", () => {});
  const get = await mount(t);
  const token = tokenFor(actor);
  for (const suffix of ["", "/" + actor]) {
    assert.equal((await get(suffix)).status, 401);
    assert.equal((await get(suffix, "invalid")).status, 401);
    assert.equal((await get(suffix, token)).status, 403);
  }
  assert.equal(reads.mock.callCount(), 0);
  role = "admin";
  for (const suffix of ["?page=1&page=2", "/bad", "/%ZZ", "/" + actor + "?page=1"]) {
    assert.equal((await get(suffix, token)).status, 400);
  }
  assert.equal(reads.mock.callCount(), 0);
  const errorBody = { success: false, message: "Failed to retrieve administrator evaluation data." };
  assert.deepEqual(await get("", token), { status: 503, body: errorBody });
  failure = new Error("private database error");
  assert.deepEqual(await get("/" + actor, token), { status: 500, body: errorBody });
});

const mongoUri = process.env.MONGO_TEST_URI;
test("standalone MongoDB evaluation reads filter and page stored metadata without changing claims", {
  skip: mongoUri ? false : "Set MONGO_TEST_URI to a dedicated standalone test database",
}, async (t) => {
  const uri = new URL(mongoUri);
  assert.match(decodeURIComponent(uri.pathname.slice(1)), /(^|[-_])test($|[-_])/i);
  uri.pathname = "/prepx_evaluation_admin_test_" + randomUUID().replaceAll("-", "");
  await mongoose.connect(uri.toString(), { autoCreate: false, autoIndex: false, monitorCommands: true });
  t.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const hello = await mongoose.connection.db.command({ hello: 1 });
  assert.equal(hello.setName, undefined);
  assert.notEqual(hello.msg, "isdbgrid");
  const [admin, owner, other, deleted] = [100, 101, 102, 103].map(oid);
  const [interview, second, orphan, badOwner] = [200, 201, 202, 203].map(oid);
  await User.collection.insertMany([
    { _id: admin, role: "admin" }, { _id: owner, name: "Candidate", email: "candidate@example.test", password: "private-password" },
    { _id: other, name: "Unrelated account", accountStatus: "suspended" },
  ]);
  await Interview.collection.insertMany([
    { _id: interview, user: owner, title: "Technical [A].*", category: "Technical", difficulty: "Advanced" },
    { _id: second, user: deleted, title: "Technical other" },
    { _id: badOwner, user: [owner], title: "Unrelated malformed interview" },
  ]);
  const claims = { evaluationStatus: "pending", evaluationAttemptCount: 1, evaluationClaimExpiresAt: date };
  const hidden = { answers: [{ answerText: "private-answer", referenceAnswerSnapshot: "private-reference" }],
    overallFeedback: "private-feedback", rawPrompt: "private-prompt", rawProviderResponse: "private-response" };
  await InterviewResult.collection.insertMany([
    { _id: oid(1), status: "completed", interview, user: owner, completedAt: date, ...hidden,
      evaluationStatus: "completed", overallScore: 0, performanceRating: "needs-practice", evaluationAttemptCount: 0,
      evaluationRequestedAt: date, evaluationStartedAt: date, evaluationCompletedAt: date,
      durationSeconds: 0, startedAt: date, totalQuestions: 2, answeredCount: 0, unansweredCount: 2,
      evaluationModel: "stored-model", evaluationPromptVersion: "1.1", rubricVersion: "1.0",
      rubricWeights: { relevance: 0.3, completeness: 0.35, clarity: 0.35 } },
    { _id: oid(2), status: "completed", interview, user: owner, completedAt: date,
      evaluationStatus: "completed", overallScore: mongoose.mongo.BSON.Decimal128.fromString("100"), performanceRating: "excellent" },
    { _id: oid(3), status: "completed", interview, user: owner, ...claims, overallScore: 90, answeredCount: 1, unansweredCount: 0 },
    { _id: oid(4), status: "completed", interview, user: owner, evaluationStatus: "failed", evaluationErrorCode: "timeout", evaluationFailedAt: date },
    { _id: oid(5), status: "completed", interview, user: owner, evaluationStatus: "failed", evaluationErrorCode: "private-provider-error" },
    { _id: oid(6), status: "completed", interview: second, user: deleted },
    { _id: oid(7), status: "completed", interview: orphan, user: owner, evaluationStatus: null },
    { _id: oid(8), status: "completed", interview: [interview], user: owner, evaluationStatus: ["completed"], overallScore: 55 },
    { _id: oid(9), status: "completed", interview, user: other, evaluationStatus: "completed", overallScore: "100" },
    { _id: oid(10), status: "completed", interview: badOwner, user: owner, evaluationStatus: "completed", overallScore: 101 },
    { _id: oid(11), status: "in-progress", interview, user: owner },
    { _id: oid(12), status: ["completed"], interview, user: owner },
    { _id: oid(13), status: "completed", interview, user: owner, evaluationStatus: "completed", overallScore: NaN },
  ]);
  const pendingBefore = await InterviewResult.collection.findOne({ _id: oid(3) });
  const commands = [];
  mongoose.connection.getClient().on("commandStarted", ({ commandName }) => commands.push(commandName));
  const get = await mount(t);
  const token = tokenFor(admin);
  const list = async (query = "") => {
    const { status, body } = await get(query ? "?" + query : "", token);
    assert.equal(status, 200);
    return body.data;
  };
  const details = async (value) => {
    const { status, body } = await get("/" + oid(value), token);
    assert.equal(status, 200);
    return body.data.evaluation;
  };
  const identifiers = (rows) => rows.map(({ id }) => Number.parseInt(id, 16));
  const listing = await list();
  assert.equal(listing.pagination.totalRecords, 11);
  assert.deepEqual(identifiers(listing.evaluations).slice(0, 2), [2, 1]);
  const byId = Object.fromEntries(listing.evaluations.map((row) => [Number.parseInt(row.id, 16), row]));
  assert.equal(byId[1].overallScore, 0);
  assert.equal(byId[2].overallScore, 100);
  for (const value of [3, 8, 9, 10, 13]) assert.equal(byId[value].overallScore, null);
  assert.equal(byId[3].evaluationStatus, "pending");
  assert.equal(byId[6].evaluationStatus, "not-requested");
  assert.equal(byId[8].evaluationStatus, "unknown");
  assert.equal(byId[4].evaluationErrorCode, "timeout");
  assert.equal(byId[5].evaluationErrorCode, null);
  assert.equal(byId[6].owner, null);
  assert.equal(byId[7].interview, null);
  assert.equal(byId[7].owner.id, String(owner));
  for (const value of [8, 9, 10]) {
    assert.equal(byId[value].owner, null);
    assert.equal(byId[value].interview, null);
  }
  assert.deepEqual(identifiers((await list("search=%5Ba%5D.%2A")).evaluations), [2, 1, 13, 5, 4, 3]);
  assert.deepEqual(identifiers((await list("evaluationStatus=unknown")).evaluations), [8]);
  assert.deepEqual(identifiers((await list("minScore=0&maxScore=100&sortBy=overallScore&sortOrder=asc")).evaluations), [1, 2]);
  assert.deepEqual(identifiers((await list("maxScore=0&performanceRating=needs-practice&evaluationStatus=completed&interviewId=" +
    interview + "&userId=" + owner)).evaluations), [1]);
  assert.deepEqual((await list("userId=" + other)).evaluations, []);
  assert.equal((await list("sortBy=evaluationAttemptCount&sortOrder=asc&limit=1")).evaluations[0].id, String(oid(2)));
  assert.equal((await list("sortBy=evaluationCompletedAt&limit=1")).evaluations[0].id, String(oid(1)));
  assert.deepEqual((await list("page=2&limit=1")).pagination, { page: 2, limit: 1, totalRecords: 11, totalPages: 11 });
  assert.deepEqual((await list("page=2")).evaluations, []);
  const detail = await details(1);
  assert.deepEqual(detail.rubricWeights, { relevance: 0.3, completeness: 0.35, clarity: 0.35 });
  assert.equal(detail.answeredCount, 0);
  assert.equal(detail.unansweredCount, 2);
  assert.equal(detail.durationSeconds, 0);
  assert.equal(detail.evaluationModel, "stored-model");
  assert.equal(detail.owner.accountStatus, "active");
  assert.equal(detail.evaluationStartedAt, date.toISOString());
  assert.equal((await details(3)).answeredCount, null);
  const legacy = await details(6);
  for (const key of ["evaluationAttemptCount", "evaluationModel", "rubricVersion", "evaluationPromptVersion", "rubricWeights"]) {
    assert.equal(legacy[key], null);
  }
  for (const value of [11, 12, 999]) assert.equal((await get("/" + oid(value), token)).status, 404);
  for (const response of [listing, detail, await details(3)]) {
    assert.doesNotMatch(JSON.stringify(response), /private-|answers"|feedback|claim|rawPrompt|providerResponse|password|authVersion/i);
  }
  assert.ok(commands.includes("aggregate"));
  assert.ok(commands.every((name) => ["find", "aggregate", "getMore"].includes(name)), commands.join(", "));
  assert.deepEqual(await InterviewResult.collection.findOne({ _id: oid(3) }), pendingBefore);

  await InterviewResult.collection.insertMany(Array.from({ length: 1000 }, (_, index) => ({
    _id: oid(1000 + index), interview: index % 2 ? interview : second, user: index % 2 ? owner : deleted,
    status: "completed", completedAt: date, evaluationStatus: "completed", overallScore: index % 101,
  })));
  for (const query of ["", "search=%5BA%5D&minScore=50", "interviewId=" + interview]) {
    const plan = await InterviewResult.aggregate(adminEvaluationsPipeline(parseAdminEvaluationsQuery(query)))
      .option({ maxTimeMS: 3000 }).explain("executionStats");
    const cursor = plan.stages.find((stage) => stage.$cursor).$cursor.executionStats;
    assert.equal(cursor.totalDocsExamined, 1013);
    const joins = plan.stages.filter((stage) => stage.$lookup).map((stage) => ({
      collection: stage.$lookup.from, indexes: stage.indexesUsed, documentsExamined: Number(stage.totalDocsExamined),
    }));
    t.diagnostic(JSON.stringify({ query: query || "default", documentsExamined: cursor.totalDocsExamined,
      candidates: cursor.nReturned, elapsedMs: cursor.executionTimeMillis, joins }));
  }
  const index = await InterviewResult.collection.createIndex({ status: 1, interview: 1 });
  const indexed = await InterviewResult.aggregate(adminEvaluationsPipeline(parseAdminEvaluationsQuery("interviewId=" + interview)))
    .option({ maxTimeMS: 3000, hint: index }).explain("executionStats");
  const indexedCursor = indexed.stages.find((stage) => stage.$cursor).$cursor.executionStats;
  assert.ok(indexedCursor.totalDocsExamined < 1013);
  t.diagnostic(JSON.stringify({ index, keysExamined: indexedCursor.totalKeysExamined, documentsExamined: indexedCursor.totalDocsExamined,
    candidates: indexedCursor.nReturned, elapsedMs: indexedCursor.executionTimeMillis }));
});
