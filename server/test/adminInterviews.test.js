import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import express from "express";
import mongoose from "mongoose";
import adminRoutes from "../routes/adminRoutes.js";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import Question from "../models/Question.js";
import User from "../models/User.js";
import { parseAdminInterviewChildQuery, parseAdminInterviewsQuery } from "../services/adminInterviewsService.js";
import { signTestToken } from "./fixtures/authToken.js";

const oid = (suffix) => new mongoose.Types.ObjectId(suffix.toString(16).padStart(24, "0"));
const base = "/api/admin/interviews";
const secret = "synthetic-administrator-interview-test-secret";
const day = new Date("2026-01-02T00:00:00.000Z");
const nextDay = new Date("2026-01-03T00:00:00.000Z");

test("interview query parsers reject operators, duplicate keys, unsupported values and invalid offsets", () => {
  assert.deepEqual(parseAdminInterviewsQuery(""), {
    page: 1, limit: 25, search: "", category: undefined, difficulty: undefined, practiceStatus: undefined,
    sortBy: "createdAt", sortOrder: "desc",
  });
  for (const query of [
    "role=admin", "page=1&page=2", "page=1&%70age=2", "category%5B%24ne%5D=x", "%24where=test",
    "page=1x", "page=0", "page=1.5", "page=102&limit=100", "limit=101", "limit=00",
    "sortBy=user", "sortOrder=ascending", "difficulty=beginner", "practiceStatus=unknown",
    "category=", "category=++", "title=X", "search=%ZZ", "search=%ED%A0%80", "search=a%00",
    "search=a%0a", "page", "page=1&", "search=" + "x".repeat(101),
  ]) assert.equal(parseAdminInterviewsQuery(query), null, query);
  assert.deepEqual(parseAdminInterviewChildQuery("page=101&limit=100"), { page: 101, limit: 100 });
  assert.equal(parseAdminInterviewChildQuery("search=A"), null);
  assert.equal(parseAdminInterviewsQuery("category=Technical&difficulty=Advanced&practiceStatus=in-progress").category, "Technical");
});

async function mount(t) {
  const app = express();
  app.use("/api/admin", adminRoutes);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return async (path, token) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    assert.equal(res.headers.get("cache-control"), "no-store");
    return { status: res.status, body: await res.json() };
  };
}

function configureSecret(t) {
  const original = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  t.after(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });
}

const tokenFor = (id, role = "admin") => signTestToken(secret, { userId: String(id), role });

test("the four routes authorize before reads and return generic input and database errors", async (t) => {
  configureSecret(t);
  const actor = oid(10);
  let role = "user";
  const identity = t.mock.method(User, "findById", () => ({
    select() { return this; },
    async lean() { return { _id: actor, role }; },
  }));
  let error = { code: 50, detail: "private DB detail" };
  const reads = t.mock.method(Interview, "aggregate", () => ({
    option() { return this; },
    async exec() { throw error; },
  }));
  t.mock.method(console, "error", () => {});
  const get = await mount(t);
  const target = `${base}/${oid(1)}`;
  for (const route of [base, target, `${target}/questions`, `${target}/attempts`]) {
    assert.equal((await get(route)).status, 401);
    assert.equal((await get(route, "invalid")).status, 401);
    assert.equal((await get(route, tokenFor(actor))).status, 403);
  }
  assert.equal(identity.mock.callCount(), 4);
  assert.equal(reads.mock.callCount(), 0);
  role = "admin";
  const token = tokenFor(actor, "user");
  for (const route of [`${base}?page=1&page=2`, `${base}/bad`, `${base}/%ZZ/questions`,
    `${target}?page=1`, `${target}/questions?sortBy=title`, `${target}/attempts?limit=101`]) {
    assert.equal((await get(route, token)).status, 400);
  }
  assert.equal(reads.mock.callCount(), 0);
  assert.deepEqual(await get(base, token), { status: 503, body: {
    success: false, message: "Failed to retrieve administrator interview data.",
  } });
  error = new Error("private DB detail");
  assert.deepEqual(await get(`${target}/questions`, token), { status: 500, body: {
    success: false, message: "Failed to retrieve administrator interview data.",
  } });
  assert.equal(reads.mock.callCount(), 2);
});

const mongoTestUri = process.env.MONGO_TEST_URI;
test("standalone MongoDB interview management preserves ownership and computes exact filtered pages", {
  skip: mongoTestUri ? false : "Set MONGO_TEST_URI to a dedicated standalone test database",
}, async (t) => {
  const uri = new URL(mongoTestUri);
  assert.match(decodeURIComponent(uri.pathname.slice(1)), /(^|[-_])test($|[-_])/i);
  uri.pathname = `/prepx_interview_test_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  configureSecret(t);
  await mongoose.connect(uri.toString(), { autoCreate: false, autoIndex: false, monitorCommands: true });
  t.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const hello = await mongoose.connection.db.command({ hello: 1 });
  assert.equal(hello.setName, undefined);
  assert.notEqual(hello.msg, "isdbgrid");

  const { BSONSymbol, Decimal128 } = mongoose.mongo.BSON;
  const admin = oid(100), owner = oid(101), suspended = oid(102), deleted = oid(103), malformed = oid(104);
  const [first, second, scheduled, orphan, badOwner, deletedInterview] = [1, 2, 3, 4, 5, 6].map(oid);
  await User.collection.insertMany([
    { _id: admin, role: "admin" },
    { _id: owner, role: "user", name: "Legacy User", email: "legacy@example.test", password: "secret fixture" },
    { _id: suspended, role: "user", name: "Suspended User", accountStatus: "suspended", authVersion: 1,
      accountStatusVersion: 1, accountStatusChangedAt: day },
    { _id: malformed, role: "user", name: [], email: "bad", accountStatus: "active", authVersion: "0" },
  ]);
  await Interview.collection.insertMany([
    { _id: first, user: owner, title: "System [QA]", category: "Technical", difficulty: "Advanced", createdAt: day, status: "scheduled" },
    { _id: second, user: suspended, title: "System [QA]", category: "Technical", difficulty: "Advanced", createdAt: day, status: "completed" },
    { _id: scheduled, user: malformed, title: "System QA", category: "technical", difficulty: "Beginner", createdAt: nextDay, status: "completed" },
    { _id: orphan, user: deleted, title: "Orphan", category: "Behavioral", difficulty: "Intermediate", createdAt: day },
    { _id: badOwner, user: [owner], title: [ "System [QA]" ], category: ["Technical"], difficulty: "bad", createdAt: "bad" },
    { _id: "malformed-interview", user: owner, title: "Ignored" },
  ]);
  await Question.collection.insertMany([
    { _id: oid(20), interview: first, order: 2, questionText: "Second", category: "Technical", difficulty: "Advanced", createdAt: day, expectedAnswer: "private answer" },
    { _id: oid(21), interview: first, order: 1, questionText: "First", createdAt: day, prompt: "private prompt" },
    { _id: oid(22), interview: first, order: 1, questionText: "First tie" },
    { _id: oid(23), interview: first, order: "0", questionText: [], difficulty: "unknown" },
    { _id: oid(24), interview: [first], order: 0, questionText: "malformed reference" },
    { _id: oid(25), interview: deletedInterview, questionText: "orphaned question" },
    { _id: oid(26), interview: badOwner, questionText: "scalar question link" },
  ]);
  const completed = (suffix, overrides = {}) => ({
    _id: oid(suffix), interview: first, user: owner, status: "completed", startedAt: day,
    completedAt: nextDay, durationSeconds: 0, totalQuestions: 0, evaluationStatus: "completed",
    overallScore: 0, performanceRating: "needs-practice", answers: [{ answerText: "private answer" }],
    overallFeedback: "private feedback", ...overrides,
  });
  await InterviewResult.collection.insertMany([
    completed(30), completed(31, { overallScore: Decimal128.fromString("66.65"), startedAt: nextDay }),
    completed(32, { overallScore: "100", performanceRating: "strong", startedAt: undefined, createdAt: nextDay }),
    completed(33, { evaluationStatus: "pending" }), completed(34, { evaluationStatus: "failed" }),
    completed(35, { evaluationStatus: null }), completed(36, { evaluationStatus: ["completed"] }),
    completed(37, { status: "in-progress" }), completed(38, { status: new BSONSymbol("completed") }),
    completed(39, { user: suspended, overallScore: 100 }), completed(40, { user: [owner], overallScore: 100 }),
    completed(41, { interview: [first] }), completed(42, { interview: String(first) }),
    completed(43, { interview: second, user: suspended, status: "in-progress" }),
    completed(44, { interview: scheduled, user: owner }),
    completed(45, { interview: orphan, user: deleted }), completed(46, { interview: badOwner, user: owner }),
    completed(47, { interview: deletedInterview }),
  ]);

  const commands = [];
  mongoose.connection.getClient().on("commandStarted", ({ commandName, command }) => {
    if (commandName === "aggregate") commands.push(command);
  });
  const get = await mount(t);
  const read = async (path, status = 200) => {
    const response = await get(path, tokenFor(admin, "user"));
    assert.equal(response.status, status, JSON.stringify(response.body));
    assert.equal(response.body.success, status === 200);
    return response.body.data;
  };
  const ids = (rows) => rows.map(({ id }) => id);
  const stringIds = (...values) => values.map(String);
  const all = await read(base);
  assert.equal(commands.length, 1);
  assert.equal(all.pagination.totalRecords, 5);
  const listing = new Map(all.interviews.map((row) => [row.id, row]));
  assert.deepEqual(listing.get(String(first)), {
    id: String(first), title: "System [QA]", category: "Technical", difficulty: "Advanced",
    practiceStatus: "completed", createdAt: day.toISOString(),
    owner: { id: String(owner), name: "Legacy User", email: "legacy@example.test", accountStatus: "active" },
    questionCount: 4, attemptCount: 9,
  });
  assert.equal(listing.get(String(second)).owner.accountStatus, "suspended");
  assert.equal(listing.get(String(scheduled)).owner.accountStatus, "unknown");
  assert.equal(listing.get(String(scheduled)).practiceStatus, "scheduled");
  assert.equal(listing.get(String(orphan)).owner, null);
  assert.equal(listing.get(String(orphan)).practiceStatus, "completed");
  assert.equal(listing.get(String(badOwner)).owner, null);
  assert.equal(listing.get(String(badOwner)).attemptCount, 0);
  assert.equal(listing.get(String(badOwner)).questionCount, 1);
  assert.equal(listing.get(String(badOwner)).title, null);

  await t.test("literal filters compose before totals and deterministic sorting", async () => {
    const query = "search=%5Bqa%5D&category=Technical&difficulty=Advanced&sortBy=title&sortOrder=asc&limit=1";
    const page1 = await read(`${base}?${query}`);
    const page2 = await read(`${base}?${query}&page=2`);
    assert.deepEqual(ids(page1.interviews), stringIds(first));
    assert.deepEqual(ids(page2.interviews), stringIds(second));
    assert.deepEqual((await read(`${base}?${query}&page=3`)), {
      interviews: [], pagination: { page: 3, limit: 1, totalRecords: 2, totalPages: 2 },
    });
    const progress = await read(`${base}?${query}&practiceStatus=in-progress`);
    assert.deepEqual(ids(progress.interviews), stringIds(second));
    assert.deepEqual(progress.pagination, { page: 1, limit: 1, totalRecords: 1, totalPages: 1 });
    assert.deepEqual(ids((await read(`${base}?practiceStatus=scheduled&category=technical`)).interviews), stringIds(scheduled));
    assert.deepEqual((await read(`${base}?search=%2E%2A`)).pagination, { page: 1, limit: 25, totalRecords: 0, totalPages: 0 });
    const filteredCommand = commands.find(({ pipeline }) => pipeline.some(({ $match }) => $match?.practiceStatus === "in-progress"));
    const explain = () => mongoose.connection.db.command({
      explain: { aggregate: filteredCommand.aggregate, pipeline: filteredCommand.pipeline,
        cursor: {}, collation: { locale: "simple" }, maxTimeMS: 3000 },
      verbosity: "executionStats",
    });
    const lookupPlan = (plan) => {
      const stage = plan.stages?.find(({ $lookup }) => $lookup?.from === filteredCommand.pipeline
        .find((stage) => stage.$lookup).$lookup.from);
      assert.ok(stage);
      return { examined: Number(stage.totalDocsExamined), indexes: stage.indexesUsed };
    };
    const baseline = lookupPlan(await explain());
    // This collection exists only in the disposable test database.
    const index = await InterviewResult.collection.createIndex({ interview: 1, user: 1 });
    const indexed = lookupPlan(await explain());
    assert.ok(indexed.indexes.includes(index));
    assert.ok(indexed.examined < baseline.examined);
    t.diagnostic(`Filtered attempt lookup before ${JSON.stringify(baseline)}, after ${JSON.stringify(indexed)}`);
  });

  await t.test("details share evaluation eligibility and report unknowns and valid zeros", async () => {
    const before = commands.length;
    const data = await read(`${base}/${first}`);
    assert.equal(commands.length - before, 1);
    assert.deepEqual(data.attempts, { total: 9, completed: 7, inProgress: 1, unknownStatus: 1 });
    assert.deepEqual(data.evaluations, {
      status: { "not-requested": 1, pending: 1, completed: 3, failed: 1, unknown: 1 },
      averageScore: 33.3, scoredAttempts: 2,
    });
    assert.equal(data.interview.questionCount, 4);
    const empty = await read(`${base}/${scheduled}`);
    assert.deepEqual(empty.attempts, { total: 0, completed: 0, inProgress: 0, unknownStatus: 0 });
    assert.equal(empty.evaluations.averageScore, null);
    assert.equal(empty.evaluations.scoredAttempts, 0);
    assert.equal((await read(`${base}/${orphan}`)).evaluations.averageScore, 0);
  });

  await t.test("child pages use strict links, stable order, and explicit privacy allowlists", async () => {
    const before = commands.length;
    const questions = await read(`${base}/${first}/questions?limit=2`);
    assert.equal(commands.length - before, 3);
    assert.deepEqual(ids(questions.questions), stringIds(oid(21), oid(22)));
    const tail = await read(`${base}/${first}/questions?page=2&limit=2`);
    assert.deepEqual(tail.questions, [
      { id: String(oid(20)), questionText: "Second", category: "Technical", difficulty: "Advanced", order: 2, createdAt: day.toISOString() },
      { id: String(oid(23)), questionText: null, category: null, difficulty: null, order: null, createdAt: null },
    ]);
    assert.equal(tail.pagination.totalRecords, 4);
    const beforeAttempts = commands.length;
    const attempts = await read(`${base}/${first}/attempts`);
    assert.equal(commands.length - beforeAttempts, 3);
    assert.equal(attempts.pagination.totalRecords, 9);
    assert.deepEqual(ids(attempts.attempts).slice(0, 2), stringIds(oid(32), oid(31)));
    const byId = new Map(attempts.attempts.map((row) => [row.id, row]));
    assert.deepEqual(byId.get(String(oid(30))), {
      id: String(oid(30)), status: "completed", startedAt: day.toISOString(), completedAt: nextDay.toISOString(),
      durationSeconds: 0, totalQuestions: 0, evaluationStatus: "completed", overallScore: 0, performanceRating: "needs-practice",
    });
    assert.equal(byId.get(String(oid(32))).overallScore, null);
    assert.equal(byId.get(String(oid(32))).performanceRating, null);
    assert.equal(byId.get(String(oid(36))).evaluationStatus, "unknown");
    assert.equal(byId.get(String(oid(37))).overallScore, null);
    assert.equal(byId.get(String(oid(38))).status, "unknown");
    assert.deepEqual((await read(`${base}/${first}/attempts?page=2&limit=20`)).attempts, []);
    assert.equal((await read(`${base}/${badOwner}/attempts`)).pagination.totalRecords, 0);
    assert.equal((await read(`${base}/${orphan}/attempts`)).pagination.totalRecords, 1);
    for (const path of ["", "/questions", "/attempts"]) await read(`${base}/${deletedInterview}${path}`, 404);
    assert.doesNotMatch(JSON.stringify([all, questions, tail, attempts]), /secret fixture|private (answer|prompt|feedback)|authVersion/);
    assert.ok(commands.every(({ maxTimeMS }) => maxTimeMS === 3000));
  });
});
