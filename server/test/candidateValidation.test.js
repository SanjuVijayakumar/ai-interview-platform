import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import User from "../models/User.js";
import { signTestToken } from "./fixtures/authToken.js";

const { ObjectId } = mongoose.Types;
const secret = "candidate-validation-fixture-secret";
const privateValue = "stored-private-fixture";
const privateFields = [
  "evaluationModel", "evaluationPromptVersion", "evaluationClaimExpiresAt",
  "rubricVersion", "rubricWeights", "referenceAnswerSnapshot", "referenceAnswerUsed",
];

async function withApi(t, { beforeResultWrite = async () => {} } = {}) {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  const user = { _id: new ObjectId(), role: "user" };
  const interview = {
    _id: new ObjectId(), user: user._id, title: "Original title", category: "Technical",
    difficulty: "Intermediate", status: "scheduled",
  };
  const question = new ObjectId();
  const result = {
    _id: new ObjectId(), __v: 0, user: user._id, interview: interview._id,
    status: "in-progress", startedAt: new Date(), totalQuestions: 1, evaluationStatus: "not-requested",
    evaluationModel: privateValue, evaluationPromptVersion: privateValue, evaluationClaimExpiresAt: new Date(),
    rubricVersion: privateValue, rubricWeights: { clarity: 1 },
    answers: [{
      _id: new ObjectId(), question, questionText: "Explain a queue.", category: "Technical",
      difficulty: "Intermediate", order: 1, answerText: "Original answer",
      referenceAnswerSnapshot: privateValue, referenceAnswerUsed: privateValue,
    }],
  };
  // Keep the production HTTP, validation, and serialization paths active.
  const matchesResult = (filter) => Object.entries(filter).every(([key, value]) =>
    value instanceof ObjectId ? value.equals(result[key]) : value === result[key]);
  t.mock.method(User.collection, "findOne", async ({ _id }) => user._id.equals(_id) ? user : null);
  t.mock.method(Interview.collection, "find", () => ({ toArray: async () => [interview] }));
  t.mock.method(InterviewResult.collection, "findOne", async (filter) => matchesResult(filter) ? result : null);
  const interviewWrite = t.mock.method(Interview.collection, "findOneAndUpdate", async (_filter, { $set }) =>
    Object.assign(interview, $set));
  const resultWrite = t.mock.method(InterviewResult.collection, "updateOne", async (filter, { $set }) => {
    await beforeResultWrite();
    if (!matchesResult(filter)) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    result.answers[0].answerText = $set["answers.0.answerText"];
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  });
  const sessionWrite = t.mock.method(InterviewResult.collection, "findOneAndUpdate", async (filter, { $set }) => {
    const { answers, ...sessionFilter } = filter;
    if (!matchesResult(sessionFilter) || (answers && !result.answers[0].question.equals(answers.$elemMatch.question))) return null;
    if ($set.status === "completed") Object.assign(result, $set);
    else result.answers[0].answerText = $set["answers.$.answerText"];
    return result;
  });
  const ai = t.mock.fn(() => { throw new Error("Unexpected AI dispatch"); });
  const server = createServer(createApp({ providerFactory: ai }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve())));
  const token = signTestToken(secret, { userId: String(user._id) });

  return {
    user, interview, result, question, interviewWrite, resultWrite, sessionWrite, ai,
    async request(method, path, body) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    },
  };
}

test("completion prevents a stale answer PATCH at the write boundary", async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const api = await withApi(t, { beforeResultWrite: () => {
    entered.resolve();
    return release.promise;
  } });
  const resultPath = `/results/${api.result._id}`;
  const completePath = `/mock-sessions/${api.result._id}/complete`;
  const patch = api.request("PATCH", resultPath, {
    answers: [{ question: String(api.question), answerText: "Stale edit" }],
  });
  let snapshot;
  try {
    await Promise.race([entered.promise, patch.then(({ status }) => assert.fail(`PATCH finished before the write barrier: ${status}`))]);
    const completed = await api.request("POST", completePath);
    assert.equal(completed.status, 200);
    assert.equal(completed.body.session.status, "completed");
    snapshot = JSON.parse(JSON.stringify(api.result));
    assert.equal(snapshot.answers[0].answerText, "Original answer");
  } finally {
    release.resolve();
    await patch;
  }
  const conflict = {
    status: 409, body: { success: false, message: "Completed interview results cannot be modified" },
  };
  assert.deepEqual(await patch, conflict);
  assert.deepEqual(await api.request("PATCH", resultPath, {
    answers: [{ question: String(api.question), answerText: "Late edit" }],
  }), conflict);
  assert.equal(api.resultWrite.mock.callCount(), 1);
  const [writeFilter] = api.resultWrite.mock.calls[0].arguments;
  assert.ok(api.user._id.equals(writeFilter.user));
  assert.equal(writeFilter.status, "in-progress");
  const replay = await api.request("POST", completePath);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.message, "Session already completed");
  assert.equal(replay.body.session.completedAt, snapshot.completedAt);
  assert.deepEqual(JSON.parse(JSON.stringify(api.result)), snapshot);
});

function assertNoInternals(body) {
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes(privateValue));
  for (const field of privateFields) assert.ok(!serialized.includes(`"${field}":`), field);
}

test("candidate writes preserve protected interview fields and omit stored result internals", async (t) => {
  const api = await withApi(t);
  const edited = await api.request("PATCH", `/interviews/${api.interview._id}`, {
    title: "Updated title", user: String(new ObjectId()), role: "admin",
    completedAt: "2026-01-01T00:00:00Z",
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.interview.title, "Updated title");
  assert.equal(edited.body.interview.user, String(api.user._id));
  assert.equal(edited.body.interview.completedAt, null);
  assert.deepEqual(Object.keys(api.interviewWrite.mock.calls[0].arguments[1].$set).sort(), ["title", "updatedAt"]);

  const result = await api.request("PATCH", `/results/${api.result._id}`, {
    answers: [{ question: String(api.question), answerText: "Updated answer" }],
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.result.answers[0].answerText, "Updated answer");
  assert.equal(api.result.answers[0].answerText, "Updated answer");
  assert.equal(result.body.result.evaluationStatus, "not-requested");
  assertNoInternals(result.body);

  const autosave = await api.request("PATCH", `/mock-sessions/${api.result._id}/answers/${api.question}`, {
    answerText: "Autosaved answer",
  });
  assert.equal(autosave.status, 200);
  assert.equal(autosave.body.saveStatus, "saved");
  assert.equal(autosave.body.answer.answerText, "Autosaved answer");
  assertNoInternals(autosave.body);
  assert.equal(api.resultWrite.mock.callCount(), 1);
  assert.equal(api.sessionWrite.mock.callCount(), 1);
});

test("malformed candidate writes return validation envelopes and leave stored data unchanged", async (t) => {
  const api = await withApi(t);
  const resultPath = `/results/${api.result._id}`;
  const sessionPath = `/mock-sessions/${api.result._id}`;
  const answerPath = `${sessionPath}/answers/${api.question}`;
  const before = await api.request("GET", resultPath);
  assert.equal(before.status, 200);
  const answer = { question: String(api.question), answerText: "Attempted change" };
  const invalidPayload = "Only a non-empty answers array may be updated";
  const invalidAnswer = "Each update must contain a valid question ID and answer text";
  const invalidAutosave = "Request body must contain only answerText as a string";

  const rejections = [
    ["PATCH", "/interviews/invalid-id", { title: "New" }, "Invalid interview ID"],
    ["PATCH", "/questions/invalid-id", { questionText: "New" }, "Invalid question ID"],
    ["PATCH", "/results/invalid-id", { answers: [answer] }, "Invalid interview result ID"],
    ["PATCH", `${sessionPath}/answers/invalid-id`, { answerText: "New" }, "Invalid question ID"],
    ["PATCH", `/interviews/${api.interview._id}`, { user: String(new ObjectId()), role: "admin" },
      "Provide at least one valid field to update"],
    ["PATCH", `/questions/${api.question}`, { questionText: { value: "New" } }, "Question text cannot be empty"],
    ["PATCH", resultPath, { answers: [answer], evaluationStatus: "completed", evaluationModel: "client value" }, invalidPayload],
    ["PATCH", resultPath, { ...JSON.parse('{"__proto__":{"status":"completed"}}'), answers: [answer] }, invalidPayload],
    ["PATCH", resultPath, { answers: [{ ...answer, referenceAnswerSnapshot: "client value" }] }, invalidAnswer],
    ["PATCH", resultPath, { answers: [{ ...answer, answerText: { value: "New" } }] }, invalidAnswer],
    ["PATCH", resultPath, { answers: [{ ...answer, question: { value: String(api.question) } }] }, invalidAnswer],
    ["PATCH", answerPath, { answerText: ["New"] }, invalidAutosave],
    ["PATCH", answerPath, { answerText: "New", answerScore: 100 }, invalidAutosave],
    ["POST", `${sessionPath}/complete`, { completedAt: "2026-01-01T00:00:00Z" },
      "Completion data is generated by the server"],
  ];
  for (const [method, path, input, message] of rejections) {
    const response = await api.request(method, path, input);
    assert.deepEqual(response, { status: 400, body: { success: false, message } }, `${method} ${path}`);
    assertNoInternals(response.body);
  }
  for (const write of [api.interviewWrite, api.resultWrite, api.sessionWrite, api.ai]) {
    assert.equal(write.mock.callCount(), 0);
  }
  assert.deepEqual(await api.request("GET", resultPath), before);
});
