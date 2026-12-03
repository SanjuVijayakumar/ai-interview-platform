import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { signTestToken } from "./fixtures/authToken.js";
import mongoose from "mongoose";
import { createServer } from "node:http";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import User from "../models/User.js";
import interviewRoutes from "../routes/interviewRoutes.js";

const testSecret = "interview-routes-test-secret-only";

function sameId(left, right) {
  return String(left) === String(right);
}

function makeInterview(user, overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    user,
    title: "Frontend Engineer",
    category: "Engineering",
    difficulty: "Intermediate",
    status: "scheduled",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    toObject() {
      const { toObject: _toObject, ...interview } = this;
      return interview;
    },
    ...overrides,
  };
}

function makeSession(user, interview, status, overrides = {}) {
  return { user, interview, status, ...overrides };
}

function queryResults(value, onSelect) {
  return {
    sort() {
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve(value).then(resolve, reject);
    },
    select(fields) {
      onSelect?.(fields);
      return this;
    },
    lean() {
      return Promise.resolve(value);
    },
  };
}

function matchesInterview(interview, filter) {
  return (!filter.$expr || interview.user instanceof mongoose.Types.ObjectId) &&
    sameId(interview.user, filter.user) &&
    (!filter.difficulty || interview.difficulty === filter.difficulty) &&
    (!filter.title || filter.title.test(interview.title));
}

async function withApi(t, { interviews = [], sessions = [], createError } = {}) {
  const oldSecret = process.env.JWT_SECRET;
  const originals = {
    find: Interview.find,
    countDocuments: Interview.countDocuments,
    findOne: Interview.findOne,
    create: Interview.create,
    findOneAndUpdate: Interview.findOneAndUpdate,
    findOneAndDelete: Interview.findOneAndDelete,
    resultFind: InterviewResult.find,
    userFindById: User.findById,
  };
  process.env.JWT_SECRET = testSecret;

  const calls = { interviewFind: 0, counts: [], pages: [], resultFind: 0, resultFilters: [], resultProjection: "", created: null, update: null };
  Interview.countDocuments = (filter) => {
    calls.counts.push(filter);
    return { exec: async () => interviews.filter((interview) => matchesInterview(interview, filter)).length };
  };
  Interview.find = (filter, projection) => {
    calls.interviewFind += 1;
    const rows = interviews.filter((interview) => matchesInterview(interview, filter));
    if (!projection) return queryResults(rows);
    const page = { filter, projection };
    calls.pages.push(page);
    return {
      sort(order) { page.order = order; return this; },
      skip(offset) { page.offset = offset; return this; },
      limit(limit) { page.limit = limit; return this; },
      async exec() {
        return rows.sort((left, right) => {
          for (const [key, direction] of Object.entries(page.order)) {
            const a = key === "createdAt" ? +left[key] : String(left[key]);
            const b = key === "createdAt" ? +right[key] : String(right[key]);
            if (a !== b) return (a > b ? 1 : -1) * direction;
          }
          return 0;
        }).slice(page.offset, page.offset + page.limit).map((row) => ({
          _id: row._id,
          toObject: () => Object.fromEntries(projection.split(" ")
            .filter((key) => Object.hasOwn(row, key)).map((key) => [key, row[key]])),
        }));
      },
    };
  };
  Interview.findOne = async (filter) => interviews.find((interview) =>
    sameId(interview._id, filter._id) && sameId(interview.user, filter.user),
  ) || null;
  Interview.create = async (document) => {
    calls.created = document;
    if (createError) throw createError;
    return { _id: new mongoose.Types.ObjectId(), ...document };
  };
  Interview.findOneAndUpdate = async (filter, update) => {
    calls.update = { filter, update };
    const interview = interviews.find((item) =>
      sameId(item._id, filter._id) && sameId(item.user, filter.user),
    );
    return interview ? { ...interview, ...update.$set } : null;
  };
  Interview.findOneAndDelete = async (filter) => interviews.find((interview) =>
    sameId(interview._id, filter._id) && sameId(interview.user, filter.user),
  ) || null;
  InterviewResult.find = (filter) => {
    calls.resultFind += 1;
    calls.resultFilters.push(filter);
    return {
      select(fields) {
        calls.resultProjection = fields;
        return this;
      },
      lean() {
        const ids = filter.interview.$in;
        return Promise.resolve(sessions
          .filter((session) =>
            sameId(session.user, filter.user) &&
            ids.some((id) => sameId(id, session.interview)) &&
            filter.status.$in.includes(session.status),
          )
          .map(({ user: _user, answers: _answers, overallFeedback: _overallFeedback, ...metadata }) => metadata));
      },
    };
  };
  User.findById = (userId) => ({
    select() {
      return this;
    },
    lean() {
      return Promise.resolve({
        _id: new mongoose.Types.ObjectId(String(userId)),
        role: "user",
      });
    },
  });

  const app = express();
  app.use(express.json());
  app.use("/api/interviews", interviewRoutes);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    Interview.find = originals.find;
    Interview.countDocuments = originals.countDocuments;
    Interview.findOne = originals.findOne;
    Interview.create = originals.create;
    Interview.findOneAndUpdate = originals.findOneAndUpdate;
    Interview.findOneAndDelete = originals.findOneAndDelete;
    InterviewResult.find = originals.resultFind;
    User.findById = originals.userFindById;
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  });

  const request = async (path, { userId, token, method = "GET", body } = {}) => {
    const authorization = token || (userId
      ? `Bearer ${signTestToken(testSecret, { userId: String(userId), role: "user" })}`
      : undefined);
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/interviews${path}`, {
      method,
      headers: {
        ...(authorization ? { Authorization: authorization } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { request, calls };
}

test("opt-in interview pagination keeps legacy shape and uses stable bounded pages", async (t) => {
  const userId = new mongoose.Types.ObjectId();
  const interviews = Array.from({ length: 27 }, () => makeInterview(userId));
  const api = await withApi(t, { interviews });
  const legacy = await api.request("/", { userId });
  assert.deepEqual(legacy.body, {
    success: true, count: 27,
    interviews: interviews.map((row) => ({
      ...JSON.parse(JSON.stringify(row.toObject())), practiceStatus: "scheduled",
    })),
  });
  assert.equal(api.calls.counts.length, 0);

  const first = await api.request("/?page=1", { userId });
  assert.equal(first.status, 200);
  assert.equal(first.body.count, 25);
  assert.equal(first.body.totalInterviews, 27);
  assert.deepEqual(first.body.pagination, { page: 1, limit: 25, totalRecords: 27, totalPages: 2 });
  const byDescendingId = interviews.map(({ _id }) => String(_id)).reverse();
  assert.deepEqual(first.body.interviews.map(({ _id }) => _id), byDescendingId.slice(0, 25));
  assert.deepEqual(api.calls.pages[0].order, { createdAt: -1, _id: -1 });
  assert.equal(api.calls.counts.length, 1);
  assert.deepEqual(api.calls.resultFilters.at(-1).interview.$in.map(String), byDescendingId.slice(0, 25));

  const second = await api.request("/?page=2&limit=25", { userId });
  assert.equal(second.status, 200);
  assert.deepEqual(second.body.interviews.map(({ _id }) => _id), byDescendingId.slice(25));
  const boundary = await api.request("/?page=101&limit=100", { userId });
  assert.equal(boundary.status, 200);
  assert.deepEqual(boundary.body, {
    success: true, count: 0, interviews: [], totalInterviews: 27,
    pagination: { page: 101, limit: 100, totalRecords: 27, totalPages: 1 },
  });
  assert.equal(api.calls.pages.at(-1).offset, 10_000);
  assert.equal(api.calls.resultFind, 3);
});

test("interview pagination counts and searches only owned interviews before paging", async (t) => {
  const userId = new mongoose.Types.ObjectId();
  const otherUser = new mongoose.Types.ObjectId();
  const match = makeInterview(userId, { title: "Learn C++ [API]", difficulty: "Advanced", internal: "private" });
  const otherDifficulty = makeInterview(userId, { title: "C++ [API]", difficulty: "Beginner" });
  const otherTitle = makeInterview(userId, { title: "Learn C [API]", difficulty: "Advanced" });
  const foreign = makeInterview(otherUser, { title: match.title, difficulty: match.difficulty });
  const api = await withApi(t, {
    interviews: [match, otherDifficulty, otherTitle, foreign],
    sessions: [
      makeSession(userId, match._id, "in-progress", { answers: ["private answer"] }),
      makeSession(otherUser, match._id, "completed"),
      makeSession(userId, otherTitle._id, "completed"),
    ],
  });

  const search = encodeURIComponent(" c++ [api] ");
  for (const [query, count] of [[`search=${search}`, 2], ["difficulty=Advanced", 2]]) {
    const response = await api.request(`/?${query}`, { userId });
    assert.equal(response.status, 200);
    assert.equal(response.body.pagination.totalRecords, count);
    assert.equal(response.body.pagination.page, 1);
    assert.equal(response.body.totalInterviews, 3);
  }
  const combined = await api.request(`/?search=${search}&difficulty=Advanced&limit=1`, { userId });
  assert.equal(combined.status, 200);
  assert.equal(combined.body.count, 1);
  assert.equal(combined.body.totalInterviews, 3);
  assert.deepEqual(combined.body.pagination, { page: 1, limit: 1, totalRecords: 1, totalPages: 1 });
  assert.deepEqual(combined.body.interviews.map(({ _id, practiceStatus }) => [_id, practiceStatus]),
    [[String(match._id), "in-progress"]]);
  assert.equal(Object.hasOwn(combined.body.interviews[0], "internal"), false);
  assert.ok(!JSON.stringify(combined.body).includes("private answer"));
  assert.deepEqual(api.calls.resultFilters.at(-1).interview.$in.map(String), [String(match._id)]);

  const empty = await api.request("/?search=no-match", { userId });
  assert.deepEqual(empty.body, {
    success: true, interviews: [], count: 0, totalInterviews: 3,
    pagination: { page: 1, limit: 25, totalRecords: 0, totalPages: 0 },
  });
  assert.equal(api.calls.resultFind, 3);
});

test("interview pagination rejects invalid parameters before list queries", async (t) => {
  const api = await withApi(t);
  const userId = new mongoose.Types.ObjectId();
  for (const query of [
    "page=0", "page=1.5", "page=9007199254740992", "limit=101", "limit=0",
    "page=102&limit=100", "page=1&%70age=2", "search=a&search=b", "page",
    "page=1&", "search=%ZZ", "search=%ED%A0%80", "search=a%00",
    "search=" + "a".repeat(101), "difficulty=advanced", "search%5B%24ne%5D=x", "user=other",
  ]) {
    assert.deepEqual(await api.request(`/?${query}`, { userId }), {
      status: 400, body: { success: false, message: "Invalid interview list parameters" },
    }, query);
  }
  assert.equal(api.calls.interviewFind, 0);
  assert.equal(api.calls.counts.length, 0);
  assert.equal(api.calls.resultFind, 0);
});

test("interview list derives scheduled, in-progress, and completed status with completed precedence", async (t) => {
  const user = new mongoose.Types.ObjectId();
  const withoutSessions = makeInterview(user, { title: "No sessions" });
  const active = makeInterview(user, { title: "Active session" });
  const completed = makeInterview(user, { title: "Completed session" });
  const repeatedCompletions = makeInterview(user, { title: "Multiple completed sessions" });
  const completedAndActive = makeInterview(user, { title: "Completed and active" });
  const interviews = [withoutSessions, active, completed, repeatedCompletions, completedAndActive];
  const sessions = [
    makeSession(user, active._id, "in-progress"),
    makeSession(user, completed._id, "completed"),
    makeSession(user, repeatedCompletions._id, "completed"),
    makeSession(user, repeatedCompletions._id, "completed"),
    makeSession(user, completedAndActive._id, "in-progress"),
    makeSession(user, completedAndActive._id, "completed"),
  ];
  const api = await withApi(t, { interviews, sessions });
  const response = await api.request("/", { userId: user });

  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.count, interviews.length);
  const byTitle = Object.fromEntries(response.body.interviews.map((item) => [item.title, item]));
  assert.equal(byTitle["No sessions"].practiceStatus, "scheduled");
  assert.equal(byTitle["Active session"].practiceStatus, "in-progress");
  assert.equal(byTitle["Completed session"].practiceStatus, "completed");
  assert.equal(byTitle["Multiple completed sessions"].practiceStatus, "completed");
  assert.equal(byTitle["Completed and active"].practiceStatus, "completed");
  assert.equal(byTitle["Completed and active"].status, "scheduled");
  assert.equal(api.calls.interviewFind, 1);
  assert.equal(api.calls.resultFind, 1);
  assert.equal(api.calls.resultProjection, "interview status");
  assert.deepEqual(api.calls.resultFilters[0].status.$in, ["completed", "in-progress"]);
});

test("interview detail returns the derived status and preserves stored status and response fields", async (t) => {
  const user = new mongoose.Types.ObjectId();
  const interview = makeInterview(user, { status: "scheduled" });
  const session = makeSession(user, interview._id, "completed");
  const api = await withApi(t, { interviews: [interview], sessions: [session] });
  const response = await api.request(`/${interview._id}`, { userId: user });

  assert.equal(response.status, 200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.interview.practiceStatus, "completed");
  assert.equal(response.body.interview.status, "scheduled");
  assert.equal(response.body.interview.title, interview.title);
  assert.equal(api.calls.resultFind, 1);
  assert.deepEqual(api.calls.resultFilters[0].interview.$in.map(String), [String(interview._id)]);
});

test("practice status is scoped to the authenticated user and owned interviews", async (t) => {
  const user = new mongoose.Types.ObjectId();
  const otherUser = new mongoose.Types.ObjectId();
  const owned = makeInterview(user, { title: "Owned interview" });
  const foreign = makeInterview(otherUser, { title: "Foreign interview" });
  const sessions = [
    makeSession(otherUser, owned._id, "completed"),
    makeSession(user, foreign._id, "completed"),
    makeSession(user, new mongoose.Types.ObjectId(), "completed"),
  ];
  const api = await withApi(t, { interviews: [owned, foreign], sessions });
  const response = await api.request("/", { userId: user });

  assert.equal(response.status, 200);
  assert.equal(response.body.interviews.length, 1);
  assert.equal(response.body.interviews[0].practiceStatus, "scheduled");
  assert.equal(String(api.calls.resultFilters[0].user), String(user));
  assert.deepEqual(api.calls.resultFilters[0].interview.$in.map(String), [String(owned._id)]);
});

test("invalid legacy session states and evaluation failures do not override practice status", async (t) => {
  const user = new mongoose.Types.ObjectId();
  const interview = makeInterview(user);
  const sessions = [
    makeSession(user, interview._id, "failed"),
    makeSession(user, interview._id, "pending"),
    makeSession(user, interview._id, "in-progress", { evaluationStatus: "failed" }),
  ];
  const api = await withApi(t, { interviews: [interview], sessions });
  const response = await api.request("/", { userId: user });

  assert.equal(response.status, 200);
  assert.equal(response.body.interviews[0].practiceStatus, "in-progress");
});

test("list response performs one session metadata query and exposes no session content", async (t) => {
  const user = new mongoose.Types.ObjectId();
  const interviews = [makeInterview(user), makeInterview(user)];
  const sessions = interviews.map((interview) => makeSession(user, interview._id, "completed", {
    answers: [{ answerText: "private answer" }],
    overallFeedback: "private feedback",
    evaluationStatus: "completed",
  }));
  const api = await withApi(t, { interviews, sessions });
  const response = await api.request("/", { userId: user });
  const serialized = JSON.stringify(response.body);

  assert.equal(response.status, 200);
  assert.equal(api.calls.interviewFind, 1);
  assert.equal(api.calls.resultFind, 1);
  assert.equal(serialized.includes("answers"), false);
  assert.equal(serialized.includes("private answer"), false);
  assert.equal(serialized.includes("private feedback"), false);
  assert.equal(serialized.includes("evaluationStatus"), false);
});

test("create keeps ownership server-controlled and CRUD ignores practiceStatus", async (t) => {
  const user = new mongoose.Types.ObjectId();
  const interview = makeInterview(user);
  const api = await withApi(t, { interviews: [interview] });
  const created = await api.request("/", {
    userId: user,
    method: "POST",
    body: {
      title: "New interview",
      category: "Engineering",
      difficulty: "Beginner",
      user: String(new mongoose.Types.ObjectId()),
      status: "completed",
      practiceStatus: "completed",
    },
  });

  assert.equal(created.status, 201);
  const fields = { user: String(user), title: "New interview", category: "Engineering", difficulty: "Beginner" };
  assert.deepEqual(api.calls.created, fields);
  assert.ok(mongoose.isObjectIdOrHexString(created.body.interview._id));
  assert.deepEqual(created.body, {
    success: true,
    message: "Interview created successfully",
    interview: { _id: created.body.interview._id, ...fields },
  });

  const updated = await api.request(`/${interview._id}`, {
    userId: user,
    method: "PATCH",
    body: { title: "Updated title", practiceStatus: "completed" },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.success, true);
  assert.equal(updated.body.interview.title, "Updated title");
  assert.equal(updated.body.interview.practiceStatus, undefined);
  assert.deepEqual(api.calls.update.update.$set, { title: "Updated title" });

  const attemptOnly = await api.request(`/${interview._id}`, {
    userId: user,
    method: "PATCH",
    body: { practiceStatus: "completed" },
  });
  assert.equal(attemptOnly.status, 400);
  assert.deepEqual(api.calls.update.update.$set, { title: "Updated title" });
});

test("interview creation rejects incomplete and invalid input before persistence", async (t) => {
  const api = await withApi(t);
  const userId = new mongoose.Types.ObjectId();
  const valid = { title: "New interview", category: "Engineering", difficulty: "Beginner" };
  const cases = [
    [{}, "All fields are required"],
    [{ ...valid, title: 42 }, "Provide a valid title, category, and difficulty"],
    [{ ...valid, category: { name: "Engineering" } }, "Provide a valid title, category, and difficulty"],
    [{ ...valid, title: "  " }, "Provide a valid title, category, and difficulty"],
    [{ ...valid, difficulty: ["Beginner"] }, "Provide a valid title, category, and difficulty"],
    [{ ...valid, difficulty: "Expert" }, "Provide a valid title, category, and difficulty"],
  ];
  for (const [body, message] of cases) {
    assert.deepEqual(await api.request("/", { userId, method: "POST", body }), {
      status: 400,
      body: { success: false, message },
    });
  }
  assert.equal(api.calls.created, null);
});

test("interview creation sanitizes model and database errors", async (t) => {
  const details = "synthetic internal database details";
  const validationError = new mongoose.Error.ValidationError();
  validationError.addError("title", new mongoose.Error.ValidatorError({ path: "title", message: details }));
  const cases = [
    ["model validation error", validationError, 400, "Invalid interview details"],
    ["model cast error", new mongoose.Error.CastError("String", details, "title"), 400, "Invalid interview details"],
    ["unexpected database error", new Error(details), 500, "Failed to create interview"],
  ];
  for (const [label, createError, status, message] of cases) {
    await t.test(label, async (subtest) => {
      const api = await withApi(subtest, { createError });
      const userId = new mongoose.Types.ObjectId();
      const body = { title: "New interview", category: "Engineering", difficulty: "Beginner" };
      assert.deepEqual(await api.request("/", { userId, method: "POST", body }), {
        status,
        body: { success: false, message },
      });
      assert.deepEqual(api.calls.created, { user: String(userId), ...body });
    });
  }
});

test("interview list and detail require authentication", async (t) => {
  const api = await withApi(t);
  const listResponse = await api.request("/");
  const detailResponse = await api.request(`/${new mongoose.Types.ObjectId()}`);

  assert.equal(listResponse.status, 401);
  assert.equal(detailResponse.status, 401);
  assert.equal(api.calls.interviewFind, 0);
  assert.equal(api.calls.resultFind, 0);
});
