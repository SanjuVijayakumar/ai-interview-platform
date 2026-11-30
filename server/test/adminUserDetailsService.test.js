import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import User from "../models/User.js";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import {
  getAdminUserDetails, getAdminUserInterviews, parseAdminUserHistoryQuery,
} from "../services/adminUserDetailsService.js";

const id = () => new mongoose.Types.ObjectId();
const mongoTestUri = process.env.MONGO_TEST_URI;

test("interview history validates raw query keys and inclusive pagination bounds", () => {
  assert.deepEqual(parseAdminUserHistoryQuery(""), { page: 1, limit: 25 });
  assert.deepEqual(parseAdminUserHistoryQuery("limit=100&page=101"), { page: 101, limit: 100 });
  assert.deepEqual(parseAdminUserHistoryQuery("limit=1&page=10001"), { page: 10001, limit: 1 });
  for (const query of ["page=0", "page=1e2", "page=1%0A", "page=9007199254740992", "page=10002&limit=1",
    "page=102&limit=100", "limit=0", "limit=101", "page=1&%70age=1", "limit[]=2", "%24where=x", "?page=1"]) {
    assert.equal(parseAdminUserHistoryQuery(query), null, query);
  }
});

test("MongoDB user details enforce scalar ownership, nullable fields and fixed query counts", {
  skip: mongoTestUri ? false : "Set MONGO_TEST_URI to a dedicated test database",
}, async (t) => {
  const databaseName = decodeURIComponent(new URL(mongoTestUri).pathname.slice(1));
  assert.match(databaseName, /(^|[-_])test($|[-_])/i);
  const connection = await mongoose.createConnection(mongoTestUri, {
    autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 5_000, monitorCommands: true,
  }).asPromise();
  const prefix = `details_${randomUUID().replaceAll("-", "")}`;
  const models = Object.fromEntries([User, Interview, InterviewResult].map(({ modelName, schema }) =>
    [modelName, connection.model(modelName, schema, `${prefix}_${modelName.toLowerCase()}`)]));
  t.after(async () => {
    try {
      for (const model of Object.values(models)) {
        await model.collection.drop().catch((error) => { if (error.code !== 26) throw error; });
      }
    } finally {
      await connection.close();
    }
  });
  const userId = id();
  const other = id();
  const empty = id();
  const [first, second] = [id(), id()];
  const foreign = id();
  const orphan = id();
  const dirtyOwner = id();
  const createdAt = new Date("2026-01-02T00:00:00Z");
  await models.User.collection.insertMany([
    { _id: userId, name: "Fixture", email: "fixture@example.test", role: "user", createdAt,
      skills: [], experience: 0, targetRole: "", password: "fixture secret" },
    { _id: empty, name: [], email: "invalid", role: ["admin"], skills: [3], experience: -1, targetRole: {} },
  ]);
  await models.Interview.collection.insertMany([
    { _id: first, user: userId, title: "First", category: "technical", difficulty: "Intermediate", createdAt },
    { _id: second, user: userId, title: "Second", category: "technical", difficulty: "Beginner", createdAt },
    { _id: "legacy", user: userId, title: {}, category: [], difficulty: "bad", createdAt: null },
    { _id: foreign, user: other, title: "Foreign", createdAt },
    { _id: dirtyOwner, user: [userId], title: "Array owner", createdAt },
  ]);
  const completed = (extra = {}) => ({
    user: userId, interview: first, status: "completed", evaluationStatus: "completed",
    answers: [{ answerText: "private fixture" }], ...extra,
  });
  await models.InterviewResult.collection.insertMany([
    ...[0, 80.25, NaN, [55], undefined].map((overallScore) => completed({ overallScore })),
    completed({ evaluationStatus: "pending" }), completed({ evaluationStatus: "failed" }),
    completed({ evaluationStatus: ["completed"], overallScore: 100 }), completed({ evaluationStatus: null }),
    completed({ status: "in-progress" }), completed({ status: ["completed"] }),
    completed({ interview: second, status: "in-progress" }),
    completed({ interview: orphan, overallScore: 20 }),
    completed({ interview: foreign, overallScore: 100 }),
    completed({ interview: dirtyOwner, overallScore: 100 }),
    completed({ interview: [first], overallScore: 100 }),
    completed({ interview: first.toHexString(), overallScore: 100 }),
    completed({ user: [userId], overallScore: 100 }),
    completed({ user: userId.toHexString(), overallScore: 100 }),
    completed({ user: other, overallScore: 100 }),
  ]);

  const commands = [];
  connection.getClient().on("commandStarted", ({ commandName, command }) => {
    if (["find", "aggregate"].includes(commandName)) commands.push(command);
  });
  const details = await getAdminUserDetails(userId, {}, models);
  assert.deepEqual(details, {
    user: { id: userId.toHexString(), name: "Fixture", email: "fixture@example.test", role: "user",
      createdAt: createdAt.toISOString(), skills: [], experience: 0, targetRole: "",
      accountStatus: "active", accountStatusVersion: 0, accountStatusChangedAt: null },
    accountManagementAvailable: false,
    interviews: { total: 3, completed: 1, pending: 2 },
    attempts: { total: 13, completed: 10, inProgress: 2, unknownStatus: 1 },
    evaluations: { status: { "not-requested": 1, pending: 1, completed: 6, failed: 1, unknown: 1 },
      averageScore: 33.4, scoredAttempts: 3 },
  });
  assert.equal(commands.length, 2);
  assert.ok(commands.every((command) => command.maxTimeMS === 3_000));
  const overviewCommand = commands[1];

  commands.length = 0;
  const history = await getAdminUserInterviews(userId, { page: 1, limit: 2 }, models);
  assert.deepEqual(history, {
    interviews: [
      { id: second.toHexString(), title: "Second", category: "technical", difficulty: "Beginner",
        practiceStatus: "in-progress", createdAt: createdAt.toISOString(), attemptCount: 1 },
      { id: first.toHexString(), title: "First", category: "technical", difficulty: "Intermediate",
        practiceStatus: "completed", createdAt: createdAt.toISOString(), attemptCount: 11 },
    ],
    pagination: { page: 1, limit: 2, totalRecords: 3, totalPages: 2 },
  });
  assert.equal(commands.length, 4);
  assert.ok(commands.every((command) => command.maxTimeMS === 3_000));
  const pageCommand = commands.find((command) => command.find === models.Interview.collection.name);
  const attemptsCommand = commands.find((command) => command.aggregate === models.InterviewResult.collection.name);
  assert.deepEqual(attemptsCommand.pipeline[0].$match.interview.$in, [second, first]);

  commands.length = 0;
  assert.deepEqual((await getAdminUserInterviews(userId, { page: 2, limit: 2 }, models)).interviews, [{
    id: null, title: null, category: null, difficulty: null, practiceStatus: "scheduled", createdAt: null, attemptCount: 0,
  }]);
  assert.equal(commands.length, 3);
  commands.length = 0;
  assert.deepEqual(await getAdminUserInterviews(userId, { page: 3, limit: 2 }, models), {
    interviews: [], pagination: { page: 3, limit: 2, totalRecords: 3, totalPages: 2 },
  });
  assert.equal(commands.length, 3);
  assert.deepEqual(await getAdminUserDetails(empty, {}, models), {
    user: { id: empty.toHexString(), name: null, email: null, role: null, createdAt: null,
      skills: null, experience: null, targetRole: null, accountStatus: "active",
      accountStatusVersion: 0, accountStatusChangedAt: null },
    accountManagementAvailable: false,
    interviews: { total: 0, completed: 0, pending: 0 },
    attempts: { total: 0, completed: 0, inProgress: 0, unknownStatus: 0 },
    evaluations: { status: { "not-requested": 0, pending: 0, completed: 0, failed: 0, unknown: 0 },
      averageScore: null, scoredAttempts: 0 },
  });
  commands.length = 0;
  assert.equal(await getAdminUserDetails(id(), {}, models), null);
  assert.equal(await getAdminUserInterviews(id(), { page: 1, limit: 25 }, models), null);
  assert.equal(commands.length, 2);

  const { BSONSymbol } = mongoose.mongo.BSON;
  await models.User.collection.updateOne({ _id: empty }, { $set: { accountStatus: new BSONSymbol("active") } });
  const malformed = await getAdminUserDetails(empty, {}, models);
  assert.equal(malformed.user.accountStatus, "unknown");
  assert.equal(malformed.user.accountStatusVersion, null);
  assert.equal(malformed.user.accountStatusChangedAt, null);
  assert.equal(Object.hasOwn(malformed.user, "authVersion"), false);

  for (const [label, command] of [["overview", overviewCommand], ["history page", pageCommand], ["history attempts", attemptsCommand]]) {
    const { find, aggregate, filter, projection, sort, skip, limit, pipeline, collation, maxTimeMS } = command;
    const explain = find
      ? { find, filter, projection, sort, skip, limit, collation, maxTimeMS }
      : { aggregate, pipeline, cursor: {}, collation, maxTimeMS };
    const plan = await connection.db.command({ explain, verbosity: "executionStats" });
    const scans = [];
    function inspect(node) {
      if (!node || typeof node !== "object") return;
      if (["COLLSCAN", "IXSCAN", "SORT"].includes(node.stage)) scans.push(node.stage);
      if (node.indexesUsed?.length) scans.push(...node.indexesUsed);
      Object.values(node).forEach(inspect);
    }
    inspect(plan);
    assert.ok(scans.length);
    t.diagnostic(`${label}: ${[...new Set(scans)].join(", ")}`);
  }
});
