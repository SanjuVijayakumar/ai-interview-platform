import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import express from "express";
import mongoose from "mongoose";
import Interview from "../models/Interview.js";
import Question from "../models/Question.js";
import User from "../models/User.js";
import adminRoutes from "../routes/adminRoutes.js";
import { parseAdminQuestionsQuery } from "../services/adminQuestionsService.js";
import { signTestToken } from "./fixtures/authToken.js";

const root = "/api/admin/questions";
const secret = "synthetic-administrator-question-test-secret";
const oid = (n) => new mongoose.Types.ObjectId(n.toString(16).padStart(24, "0"));
const token = (id, role = "admin") => signTestToken(secret, { userId: String(id), role });

async function mount(t) {
  const original = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  const app = express();
  app.use("/api/admin", adminRoutes);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });
  return async (path, bearer) => {
    const response = await fetch("http://127.0.0.1:" + server.address().port + path, {
      headers: bearer ? { Authorization: "Bearer " + bearer } : {},
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    return { status: response.status, body: await response.json() };
  };
}

test("question query validation is strict and uses the existing pagination bounds", () => {
  assert.deepEqual(parseAdminQuestionsQuery(""), {
    page: 1, limit: 25, search: "", category: undefined, difficulty: undefined, interviewId: undefined,
    sortBy: "createdAt", sortOrder: "desc",
  });
  assert.equal(parseAdminQuestionsQuery("page=101&limit=100").page, 101);
  for (const query of [
    "page=102&limit=100", "limit=101", "limit=0", "page=1&%70age=2", "page=1&",
    "category%5B%24ne%5D=x", "%24where=x", "category=++", "difficulty=advanced", "interviewId=bad",
    "sortBy=expectedAnswer", "sortOrder=descending", "unknown=x", "search=%", "search=a%00",
    "search=" + "x".repeat(101),
  ]) assert.equal(parseAdminQuestionsQuery(query), null, query);
});

test("question routes authorize before reading and redact database failures", async (t) => {
  const get = await mount(t);
  const id = oid(1);
  let role = "user";
  t.mock.method(User, "findById", () => ({
    select() { return this; },
    async lean() { return { _id: id, role }; },
  }));
  let failure = { code: 50, message: "private database text" };
  const reads = t.mock.method(Question, "aggregate", () => ({
    option() { return this; },
    async exec() { throw failure; },
  }));
  t.mock.method(console, "error", () => {});

  for (const path of [root, root + "/" + id]) {
    assert.equal((await get(path)).status, 401);
    assert.equal((await get(path, "invalid")).status, 401);
    assert.equal((await get(path, token(id))).status, 403);
  }
  assert.equal(reads.mock.callCount(), 0);
  role = "admin";
  for (const path of [root + "?limit=101", root + "/bad", root + "/%ZZ", root + "/" + id + "?page=1"]) {
    assert.equal((await get(path, token(id, "user"))).status, 400);
  }
  assert.equal(reads.mock.callCount(), 0);
  assert.deepEqual(await get(root, token(id, "user")), {
    status: 503, body: { success: false, message: "Failed to retrieve administrator question data." },
  });
  failure = new Error("private database text");
  assert.deepEqual(await get(root + "/" + id, token(id)), {
    status: 500, body: { success: false, message: "Failed to retrieve administrator question data." },
  });
  assert.equal(reads.mock.callCount(), 2);
});

const mongoTestUri = process.env.MONGO_TEST_URI;
test("standalone MongoDB returns projected question pages, scalar associations, and safe legacy values", {
  skip: mongoTestUri ? false : "Set MONGO_TEST_URI to a dedicated standalone test database",
}, async (t) => {
  const uri = new URL(mongoTestUri);
  assert.match(decodeURIComponent(uri.pathname.slice(1)), /(^|[-_])test($|[-_])/i);
  uri.pathname = "/prepx_question_test_" + randomUUID().replaceAll("-", "");
  await mongoose.connect(uri.toString(), { autoCreate: false, autoIndex: false, monitorCommands: true });
  t.after(async () => {
    try { await mongoose.connection.dropDatabase(); }
    finally { await mongoose.disconnect(); }
  });
  const hello = await mongoose.connection.db.command({ hello: 1 });
  assert.equal(hello.setName, undefined);
  assert.notEqual(hello.msg, "isdbgrid");

  const [admin, owner, malformedOwner, absentOwner, interview, badInterview, orphanInterview, deleted] =
    [100, 101, 102, 103, 200, 201, 202, 203].map(oid);
  const createdAt = new Date("2026-01-02T00:00:00.000Z");
  await User.collection.insertMany([
    { _id: admin, role: "admin" },
    { _id: owner, role: "user", name: "Owner", email: "owner@example.test", password: "private" },
    { _id: malformedOwner, role: "user", name: [], email: "invalid", authVersion: "0" },
  ]);
  await Interview.collection.insertMany([
    { _id: interview, user: owner, title: "Systems", category: "Technical", difficulty: "Advanced", createdAt },
    { _id: badInterview, user: [owner], title: "Array owner" },
    { _id: orphanInterview, user: absentOwner, title: "Deleted owner" },
    { _id: oid(204), user: malformedOwner },
  ]);
  const common = { questionText: "Explain [QA].", category: "Technical", difficulty: "Advanced", order: 0, createdAt };
  await Question.collection.insertMany([
    { ...common, _id: oid(1), interview, expectedAnswer: "private", provider: "private", source: "private" },
    { ...common, _id: oid(2), interview, order: mongoose.mongo.BSON.Decimal128.fromString("0") },
    { ...common, _id: oid(3), interview: deleted, category: "technical" },
    { ...common, _id: oid(4), interview: [interview], questionText: "Explain QAx" },
    { ...common, _id: oid(5), interview: badInterview, questionText: ["[QA]"], difficulty: ["Advanced"], category: ["Technical"],
      order: "0", createdAt: "2026-01-02" },
    { ...common, _id: oid(6), interview: orphanInterview, questionText: "Describe a deployment" },
    { ...common, _id: oid(7), interview: oid(204) },
    { ...common, _id: "legacy-id", interview },
    { ...common, _id: oid(8), interview: String(interview) },
    { ...common, _id: oid(9), interview: deleted },
  ]);

  const commands = [];
  mongoose.connection.getClient().on("commandStarted", ({ commandName, command }) => {
    if (commandName === "aggregate" && command.aggregate === Question.collection.name) commands.push(command);
  });
  const get = await mount(t);
  const bearer = token(admin, "user");
  async function read(path) {
    const { status, body } = await get(path, bearer);
    assert.equal(status, 200);
    assert.equal(body.success, true);
    return body.data;
  }
  const first = await read(root);
  assert.deepEqual(first.pagination, { page: 1, limit: 25, totalRecords: 9, totalPages: 1 });
  assert.deepEqual(first.questions.filter(({ createdAt: date }) => date).map(({ id }) => id),
    [9, 8, 7, 6, 4, 3, 2, 1].map((n) => String(oid(n))));
  assert.equal(commands.length, 1);
  assert.equal(commands[0].maxTimeMS, 3000);
  const search = "?search=%5Bqa%5D.&category=Technical&difficulty=Advanced&interviewId=" + interview;
  for (const sort of ["questionText", "difficulty", "createdAt"]) {
    const query = search + "&sortBy=" + sort + "&sortOrder=asc&limit=1";
    for (const p of [1, 2, 3]) {
      const listing = await read(root + query + "&page=" + p);
      assert.deepEqual(listing.pagination, { page: p, limit: 1, totalRecords: 2, totalPages: 2 });
      assert.deepEqual(listing.questions.map(({ id }) => id), p <= 2 ? [String(oid(p))] : []);
    }
  }
  assert.deepEqual((await read(root + "?search=missing")).questions, []);
  assert.deepEqual((await read(root + "?category=technical")).questions.map(({ id }) => id), [String(oid(3))]);
  assert.equal((await read(root + "?difficulty=Advanced")).pagination.totalRecords, 8);
  assert.deepEqual((await read(root + "?interviewId=" + deleted)).questions.map(({ interview: parent, owner: who }) => [parent, who]),
    [[null, null], [null, null]]);

  const byId = (n) => read(root + "/" + oid(n)).then(({ question }) => question);
  assert.deepEqual(await byId(1), {
    id: String(oid(1)), questionText: common.questionText, category: "Technical", difficulty: "Advanced", order: 0,
    createdAt: createdAt.toISOString(), interview: { id: String(interview), title: "Systems", category: "Technical",
      difficulty: "Advanced", createdAt: createdAt.toISOString() },
    owner: { id: String(owner), name: "Owner", email: "owner@example.test", accountStatus: "active" },
  });
  for (const n of [3, 4, 8, 9]) {
    const row = await byId(n);
    assert.equal(row.interview, null);
    assert.equal(row.owner, null);
  }
  assert.deepEqual(await byId(5), {
    id: String(oid(5)), questionText: null, category: null, difficulty: null, order: null, createdAt: null,
    interview: { id: String(badInterview), title: "Array owner", category: null, difficulty: null, createdAt: null },
    owner: null,
  });
  assert.equal((await byId(6)).owner, null);
  assert.equal((await byId(2)).order, 0);
  assert.deepEqual((await byId(7)).owner, { id: String(malformedOwner), name: null, email: null, accountStatus: "unknown" });
  assert.deepEqual(await get(root + "/" + oid(404), bearer), {
    status: 404, body: { success: false, message: "Question not found." },
  });

  // Compare the default listing with and without a candidate index on synthetic records.
  await Question.collection.insertMany(Array.from({ length: 1200 }, (_, i) => ({
    ...common, _id: oid(1000 + i), interview, createdAt: new Date(createdAt.getTime() + i),
  })));
  const { aggregate, pipeline, collation } = commands[0];
  const explain = () => mongoose.connection.db.command({
    explain: { aggregate, pipeline, cursor: {}, collation }, verbosity: "executionStats",
  });
  const baseline = await explain();
  await Question.collection.createIndex({ createdAt: -1, _id: -1 }, { name: "synthetic_default_sort" });
  const candidate = await explain();
  const stats = (plan) => plan.stages.find((stage) => stage.$cursor).$cursor;
  assert.equal(stats(baseline).executionStats.totalDocsExamined, 1210);
  assert.match(JSON.stringify(stats(candidate).queryPlanner.winningPlan), /synthetic_default_sort/);
  assert.equal(stats(candidate).executionStats.totalKeysExamined, 1210);
  t.diagnostic("Synthetic default sort: 1210 documents examined without index, 1210 keys examined with index. Exact totals still cover every candidate.");
});
