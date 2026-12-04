import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import Question from "../models/Question.js";
import User from "../models/User.js";
import { signTestToken } from "./fixtures/authToken.js";

const { ObjectId } = mongoose.Types;
const secret = "candidate-ownership-test-secret";
const interviewMissing = "Interview not found";
const questionMissing = "Question not found";
const resultMissing = "Interview result not found";
const sessionMissing = "Mock interview session not found";

function candidate(label) {
  const user = { _id: new ObjectId(), role: "user", accountStatus: "active", authVersion: 0 };
  const interview = {
    _id: new ObjectId(), user: user._id, title: `${label} interview`,
    category: "Technical", difficulty: "Intermediate", status: "scheduled",
  };
  const question = {
    _id: new ObjectId(), interview: interview._id, questionText: `${label} question`,
    category: interview.category, difficulty: interview.difficulty, order: 1,
    expectedAnswer: `${label} reference`,
  };
  const answer = {
    _id: new ObjectId(), question: question._id, questionText: question.questionText, category: question.category,
    difficulty: question.difficulty, order: question.order, answerText: `${label} answer`,
    referenceAnswerSnapshot: question.expectedAnswer,
  };
  const session = {
    _id: new ObjectId(), user: user._id, interview: interview._id, status: "in-progress",
    startedAt: new Date("2026-01-01T00:00:00Z"), createdAt: new Date("2026-01-01T00:00:00Z"),
    totalQuestions: 1, answers: [answer], evaluationModel: "private evaluation model",
  };
  const evaluation = {
    ...session, _id: new ObjectId(), status: "completed", completedAt: new Date("2026-01-01T00:05:00Z"),
    evaluationStatus: "completed", evaluationAttemptCount: 1, overallScore: 83,
  };
  return { user, interview, question, session, evaluation };
}

// Stub the collection boundary so Express, authentication, Mongoose queries, and serializers are real.
// Match the actual filter keys: a missing owner predicate must leave the foreign row visible.
function matches(row, filter) {
  return Object.entries(filter).every(([key, value]) => {
    if (key === "$expr") {
      assert.deepEqual(value, { $eq: [{ $type: "$user" }, "objectId"] });
      return row.user instanceof ObjectId;
    }
    if (Array.isArray(value?.$in)) return value.$in.some((id) => String(id) === String(row[key]));
    if (value?.$ne !== undefined) return row[key] !== value.$ne;
    if (value?.$elemMatch) return row[key].some((item) => matches(item, value.$elemMatch));
    assert.ok(value instanceof ObjectId || typeof value === "string", `Unsupported test filter: ${key}`);
    return String(value) === String(row[key]);
  });
}

function stubCollection(t, model, rows, unexpectedWrites) {
  const matching = (filter) => rows.filter((row) => matches(row, filter));
  t.mock.method(model.collection, "findOne", async (filter) => matching(filter)[0] ?? null);
  t.mock.method(model.collection, "find", (filter, { sort, skip = 0, limit } = {}) => ({
    async toArray() {
      const rows = matching(filter);
      const fields = Object.entries(sort ?? {});
      rows.sort((left, right) => {
        for (const [key, direction] of fields) {
          const a = key === "createdAt" ? +left[key] : String(left[key]);
          const b = key === "createdAt" ? +right[key] : String(right[key]);
          if (a !== b) return (a > b ? 1 : -1) * direction;
        }
        return 0;
      });
      return rows.slice(skip, limit === undefined ? undefined : skip + limit);
    },
  }));
  t.mock.method(model.collection, "countDocuments", async (filter) => matching(filter).length);
  for (const method of ["insertOne", "updateOne", "findOneAndUpdate", "findOneAndDelete"]) {
    t.mock.method(model.collection, method, async (filter) => {
      if (method !== "insertOne" && matching(filter).length === 0) return null;
      unexpectedWrites.push(`${model.modelName}.${method}`);
      throw new Error("Ownership check allowed a write");
    });
  }
}

async function withApi(t, { extraOwnedResults = 0 } = {}) {
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  t.after(() => {
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  });

  const alice = candidate("Alice");
  const bob = candidate("Bob");
  const candidates = [alice, bob];
  const unexpectedWrites = [];
  stubCollection(t, User, candidates.map(({ user }) => user), unexpectedWrites);
  stubCollection(t, Interview, candidates.map(({ interview }) => interview), unexpectedWrites);
  stubCollection(t, Question, candidates.map(({ question }) => question), unexpectedWrites);
  const extra = Array.from({ length: extraOwnedResults }, () => ({ ...alice.session, _id: new ObjectId() }));
  stubCollection(t, InterviewResult, [...candidates.flatMap(({ session, evaluation }) => [session, evaluation]), ...extra], unexpectedWrites);
  const ai = t.mock.fn(() => {
    throw new Error("Ownership checks must run before AI dispatch");
  });
  const server = createServer(createApp({ providerFactory: ai }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve())));

  function client({ user }) {
    const token = signTestToken(secret, { userId: String(user._id) });
    return async (path, { method = "GET", body } = {}) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
  }

  return {
    alice, bob, extra, owner: client(alice), other: client(bob),
    assertNoWrites() {
      assert.deepEqual(unexpectedWrites, []);
      assert.equal(ai.mock.callCount(), 0);
    },
  };
}

async function assertHidden(request, path, message, options) {
  assert.deepEqual(await request(path, options), {
    status: 404,
    body: { success: false, message },
  }, `${options?.method ?? "GET"} ${path}`);
}

async function read(request, path) {
  const response = await request(path);
  assert.equal(response.status, 200, path);
  assert.equal(response.body.success, true, path);
  return response.body;
}

test("result pagination pages only owned records and retains populated and sanitized answers", async (t) => {
  const { alice, bob, owner, other } = await withApi(t);
  const defaults = await read(owner, "/results");
  assert.deepEqual(defaults.pagination, { page: 1, limit: 25, totalRecords: 2, totalPages: 1 });
  assert.equal(defaults.count, 2);

  const first = await read(owner, "/results?limit=1");
  const second = await read(owner, "/results?page=2&limit=1");
  assert.deepEqual(first.pagination, { page: 1, limit: 1, totalRecords: 2, totalPages: 2 });
  assert.deepEqual(second.pagination, { page: 2, limit: 1, totalRecords: 2, totalPages: 2 });
  assert.equal(first.count, 1);
  assert.equal(second.count, 1);
  assert.deepEqual([first.results[0]._id, second.results[0]._id], [String(alice.evaluation._id), String(alice.session._id)]);
  assert.equal(first.results[0].interview.title, alice.interview.title);
  assert.equal(first.results[0].answers[0].answerText, alice.session.answers[0].answerText);
  assert.equal(Object.hasOwn(first.results[0].answers[0], "referenceAnswerSnapshot"), false);
  assert.equal(Object.hasOwn(first.results[0], "evaluationModel"), false);
  assert.deepEqual(first.results[0], defaults.results.find(({ _id }) => _id === first.results[0]._id));
  assert.equal((await read(other, "/results?limit=1")).results[0]._id, String(bob.evaluation._id));

  assert.deepEqual(await read(owner, "/results?page=101&limit=100"), {
    success: true, count: 0, results: [],
    pagination: { page: 101, limit: 100, totalRecords: 2, totalPages: 1 },
  });
  for (const query of ["page=0", "limit=101", "page=102&limit=100", "page=1&%70age=2", "page", "limit=%ZZ", "user=other"]) {
    assert.deepEqual(await owner(`/results?${query}`), {
      status: 400, body: { success: false, message: "Invalid result list parameters" },
    }, query);
  }
});

test("result lists default to 25 rows and traverse tied timestamps without duplicates", async (t) => {
  const { alice, extra, owner, other } = await withApi(t, { extraOwnedResults: 26 });
  const first = await read(owner, "/results");
  assert.equal(first.count, 25);
  assert.deepEqual(first.pagination, { page: 1, limit: 25, totalRecords: 28, totalPages: 2 });
  const second = await read(owner, "/results?page=2&limit=25");
  assert.equal(second.count, 3);
  assert.deepEqual(second.pagination, { ...first.pagination, page: 2 });
  const ids = [...first.results, ...second.results].map(({ _id }) => _id);
  const expected = [alice.session, alice.evaluation, ...extra].map(({ _id }) => String(_id)).reverse();
  assert.deepEqual(ids, expected);
  assert.equal(new Set(ids).size, 28);
  assert.equal((await read(other, "/results")).pagination.totalRecords, 2);
});

test("candidate interviews and questions are isolated by interview ownership", async (t) => {
  const { alice, bob, owner, other, assertNoWrites } = await withApi(t);
  const interview = `/interviews/${alice.interview._id}`;
  const questions = `/questions/${alice.interview._id}`;
  const question = `/questions/${alice.question._id}`;

  for (const [request, candidate] of [[owner, alice], [other, bob]]) {
    const list = await read(request, "/interviews");
    assert.equal(list.count, 1);
    assert.deepEqual(list.interviews.map(({ _id }) => _id), [String(candidate.interview._id)]);
  }
  const originalInterview = await read(owner, interview);
  assert.equal(originalInterview.interview.title, alice.interview.title);
  const originalQuestions = await read(owner, questions);
  assert.deepEqual(originalQuestions.questions.map(({ _id }) => _id), [String(alice.question._id)]);

  await assertHidden(other, interview, interviewMissing);
  await assertHidden(other, interview, interviewMissing, { method: "PATCH", body: { title: "Foreign edit" } });
  await assertHidden(other, interview, interviewMissing, { method: "DELETE" });
  await assertHidden(other, questions, interviewMissing);
  await assertHidden(other, "/questions", interviewMissing, {
    method: "POST",
    body: {
      interview: String(alice.interview._id), questionText: "Foreign question",
      category: "Technical", difficulty: "Intermediate", order: 2,
    },
  });
  await assertHidden(other, question, questionMissing, { method: "PATCH", body: { questionText: "Foreign edit" } });
  await assertHidden(other, question, questionMissing, { method: "DELETE" });

  assertNoWrites();
  assert.deepEqual(await read(owner, interview), originalInterview);
  assert.deepEqual(await read(owner, questions), originalQuestions);
});

test("candidate results and mock sessions are isolated by owner", async (t) => {
  const { alice, bob, owner, other, assertNoWrites } = await withApi(t);
  const result = `/results/${alice.session._id}`;
  const sessions = `/interviews/${alice.interview._id}/sessions`;
  const session = `/mock-sessions/${alice.session._id}`;
  const evaluation = `/mock-sessions/${alice.evaluation._id}/evaluation`;

  for (const [request, candidate] of [[owner, alice], [other, bob]]) {
    const list = await read(request, "/results");
    assert.equal(list.count, 2);
    assert.deepEqual(new Set(list.results.map(({ _id }) => _id)),
      new Set([String(candidate.session._id), String(candidate.evaluation._id)]));
  }
  const originalResult = await read(owner, result);
  assert.equal(originalResult.result.answers[0].answerText, alice.session.answers[0].answerText);
  const originalSession = await read(owner, session);
  assert.equal(originalSession.session.status, "in-progress");
  const originalInProgress = await read(owner, `${sessions}/in-progress`);
  assert.deepEqual(originalInProgress, originalSession);
  const originalEvaluation = await read(owner, evaluation);
  assert.equal(originalEvaluation.evaluation.overallScore, alice.evaluation.overallScore);

  await assertHidden(other, result, resultMissing);
  await assertHidden(other, result, resultMissing, {
    method: "PATCH",
    body: { answers: [{ question: String(alice.question._id), answerText: "Foreign edit" }] },
  });
  await assertHidden(other, result, resultMissing, { method: "DELETE" });
  await assertHidden(other, "/results", interviewMissing, {
    method: "POST", body: { interview: String(alice.interview._id), answers: [] },
  });
  await assertHidden(other, sessions, interviewMissing, { method: "POST" });
  await assertHidden(other, `${sessions}/in-progress`, interviewMissing);
  await assertHidden(other, session, sessionMissing);
  await assertHidden(other, `${session}/answers/${alice.question._id}`, sessionMissing, {
    method: "PATCH", body: { answerText: "Foreign edit" },
  });
  await assertHidden(other, `${session}/complete`, sessionMissing, { method: "POST" });
  await assertHidden(other, evaluation, sessionMissing);
  await assertHidden(other, evaluation, sessionMissing, { method: "POST", body: { retry: false } });

  assertNoWrites();
  assert.deepEqual(await read(owner, result), originalResult);
  assert.deepEqual(await read(owner, session), originalSession);
  assert.deepEqual(await read(owner, evaluation), originalEvaluation);
});
