import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { signTestToken } from "./fixtures/authToken.js";
import mongoose from "mongoose";
import { createServer } from "node:http";
import Interview from "../models/Interview.js";
import InterviewResult from "../models/InterviewResult.js";
import Question from "../models/Question.js";
import User from "../models/User.js";
import authMiddleware from "../middleware/authMiddleware.js";
import adminRoutes from "../routes/adminRoutes.js";
import { createApp } from "../app.js";

const TEST_SECRET = "admin-routes-isolated-test-secret";
const ADMIN_ACCESS_DENIED = {
  success: false,
  message: "Access denied. Administrator privileges are required.",
};

function createToken(userId, role, options) {
  return signTestToken(TEST_SECRET, { userId, role }, options);
}

async function createAdminApi(t, lookupUser = () => null, queryParser, productionApp) {
  const previousSecret = process.env.JWT_SECRET;
  const originalFindById = User.findById;
  const originalConsoleError = console.error;
  const lookups = [];
  let broadRouterCalls = 0;
  process.env.JWT_SECRET = TEST_SECRET;
  console.error = () => {};
  User.findById = (userId) => {
    lookups.push(String(userId));
    return {
      select() {
        return this;
      },
      lean() {
        const result = Promise.resolve().then(() => lookupUser(String(userId)));
        return Object.assign(result, { exec: () => result });
      },
    };
  };

  const app = productionApp ?? express();
  if (queryParser) app.set("query parser", queryParser);
  if (!productionApp) {
    app.use(express.json());
    app.use("/api/admin", adminRoutes);
    app.use("/api/admin", (req, res) => {
      res.status(404).json({ success: false, message: "Admin endpoint not found" });
    });
    app.use("/api", authMiddleware, (req, res) => {
      broadRouterCalls += 1;
      res.status(404).json({ success: false, message: "Not found" });
    });
  }

  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  t.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    User.findById = originalFindById;
    console.error = originalConsoleError;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });

  return {
    lookups,
    get broadRouterCalls() {
      return broadRouterCalls;
    },
    async request({ token, path = "/api/admin/me", method = "GET", headers = {}, body } = {}) {
      const requestHeaders = { ...headers };
      if (token) requestHeaders.Authorization = `Bearer ${token}`;
      if (body !== undefined) requestHeaders["Content-Type"] = "application/json";
      const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method,
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json(), headers: response.headers };
    },
  };
}

function validUserId() {
  return new mongoose.Types.ObjectId().toString();
}

function databaseUser(userId, role) {
  return {
    _id: new mongoose.Types.ObjectId(userId),
    role,
    email: "private@example.test",
    password: "private-password-hash",
    name: "Private Name",
    skills: ["private skill"],
  };
}

test("admin router requires a missing authentication token", async (t) => {
  const api = await createAdminApi(t);
  const response = await api.request();

  assert.equal(response.status, 401);
  assert.equal(response.body.success, false);
  assert.deepEqual(api.lookups, []);
});

const USERS_PATH = "/api/admin/users";

function stubUserListing(t, { countError, pageError, rows = [] } = {}) {
  return [
    t.mock.method(User, "countDocuments", () => ({
      async exec() {
        if (countError) throw countError;
        return rows.length;
      },
    })),
    t.mock.method(User, "find", () => ({
      sort() { return this; },
      skip() { return this; },
      limit() { return this; },
      lean() { return this; },
      async exec() {
        if (pageError) throw pageError;
        return rows;
      },
    })),
  ];
}

test("user listing uses the current database role and is never cached", async (t) => {
  const userId = validUserId();
  let currentRole = "user";
  const api = await createAdminApi(t, (id) => id === userId ? databaseUser(id, currentRole) : null);
  const queries = stubUserListing(t, {
    rows: [{ ...databaseUser(userId, "admin"), createdAt: new Date("2026-01-02T03:04:05Z"), token: "private" }],
  });

  for (const [token, status] of [
    [undefined, 401],
    ["invalid", 401],
    [createToken(userId, "admin", { expired: true }), 401],
    [createToken(validUserId(), "admin"), 401],
    [createToken(userId, "user"), 403],
    [createToken(userId, "admin"), 403],
  ]) {
    const response = await api.request({ path: USERS_PATH, token });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.body.success, false);
    assert.equal(Object.hasOwn(response.body, "data"), false);
  }
  assert.ok(queries.every(({ mock }) => mock.callCount() === 0));

  currentRole = "admin";
  const response = await api.request({ path: USERS_PATH, token: createToken(userId, "user") });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(response.body, {
    success: true,
    data: {
      users: [{
        id: userId, name: "Private Name", email: "private@example.test",
        role: "admin", createdAt: "2026-01-02T03:04:05.000Z", accountStatus: "active",
      }],
      pagination: { page: 1, limit: 25, totalRecords: 1, totalPages: 1 },
    },
  });
  assert.ok(queries.every(({ mock }) => mock.callCount() === 1));
});

test("user listing rejects invalid wire parameters even with a normalizing query parser", async (t) => {
  const userId = validUserId();
  const api = await createAdminApi(t, (id) => databaseUser(id, "admin"), () => ({ page: "1" }));
  const token = createToken(userId, "admin");
  const queries = stubUserListing(t);

  for (const query of [
    "page=1&page=2", "page=1&%70age=1", "page%5B%5D=1", "role%5B%24ne%5D=admin",
    "%24where=x", "unknown=1", "sortBy=__proto__", "sortOrder=DESC", "role=",
    "page=1e2", "page=1.0", "page=0", "page=9007199254740992", "limit=101",
    "page=102&limit=100", "search=" + "%20".repeat(101), "search=%00",
  ]) {
    const response = await api.request({ path: `${USERS_PATH}?${query}`, token });
    assert.equal(response.status, 400, query);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(response.body, {
      success: false, message: "Invalid administrator user listing query parameters.",
    });
  }
  assert.ok(queries.every(({ mock }) => mock.callCount() === 0));
});

test("user listing returns generic errors when either query fails", async (t) => {
  for (const [query, error, status] of [
    ["countError", new Error("private database detail"), 500],
    ["pageError", Object.assign(new Error("private database detail"), { code: 50 }), 503],
  ]) {
    await t.test(query, async (subtest) => {
      const userId = validUserId();
      const api = await createAdminApi(subtest, (id) => databaseUser(id, "admin"));
      const queries = stubUserListing(subtest, { [query]: error, rows: [databaseUser(userId, "admin")] });
      const response = await api.request({ path: USERS_PATH, token: createToken(userId, "admin") });
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(response.body, {
        success: false, message: "Failed to retrieve administrator users.",
      });
      assert.ok(queries.every(({ mock }) => mock.callCount() === 1));
    });
  }
});

test("invalid and expired authentication tokens return 401", async (t) => {
  const userId = validUserId();
  const api = await createAdminApi(t, (id) => databaseUser(id, "admin"));
  const invalid = await api.request({
    token: signTestToken("different-isolated-secret", { userId }),
  });
  const expired = await api.request({
    token: createToken(userId, "admin", { expired: true }),
  });

  assert.equal(invalid.status, 401);
  assert.equal(expired.status, 401);
  assert.deepEqual(api.lookups, []);
});

test("authenticated regular users receive 403", async (t) => {
  const userId = validUserId();
  const api = await createAdminApi(t, (id) => databaseUser(id, "user"));
  const response = await api.request({ token: createToken(userId, "user") });

  assert.equal(response.status, 403);
  assert.deepEqual(response.body, ADMIN_ACCESS_DENIED);
});

test("administrator identity response contains only userId and role with one lookup", async (t) => {
  const userId = validUserId();
  const api = await createAdminApi(t, (id) => databaseUser(id, "admin"));
  const response = await api.request({ token: createToken(userId, "admin") });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    success: true,
    data: { userId, role: "admin" },
  });
  assert.deepEqual(Object.keys(response.body.data).sort(), ["role", "userId"]);
  assert.equal(JSON.stringify(response.body).includes("private"), false);
  assert.deepEqual(api.lookups, [userId]);
});

test("current database role overrides stale JWT role claims", async (t) => {
  const userId = validUserId();
  let currentRole = "user";
  const api = await createAdminApi(t, (id) => databaseUser(id, currentRole));
  const denied = await api.request({ token: createToken(userId, "admin") });
  assert.equal(denied.status, 403);

  currentRole = "admin";
  const allowed = await api.request({ token: createToken(userId, "user") });
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.body.data, { userId, role: "admin" });
});

test("deleted users and unsupported database roles return 401", async (t) => {
  const userId = validUserId();
  const deletedUser = await createAdminApi(t, () => null);
  const deletedResponse = await deletedUser.request({
    token: createToken(userId, "admin"),
  });
  assert.equal(deletedResponse.status, 401);

  const unsupportedRole = await createAdminApi(t, (id) => databaseUser(id, "superadmin"));
  const unsupportedResponse = await unsupportedRole.request({
    token: createToken(userId, "admin"),
  });
  assert.equal(unsupportedResponse.status, 401);
});

test("database connectivity and unexpected failures prevent administrator access", async (t) => {
  const userId = validUserId();
  const unavailable = await createAdminApi(t, () => {
    const error = new Error("private connection detail");
    error.name = "MongoServerSelectionError";
    throw error;
  });
  const unavailableResponse = await unavailable.request({
    token: createToken(userId, "admin"),
  });
  assert.equal(unavailableResponse.status, 503);
  assert.equal(JSON.stringify(unavailableResponse.body).includes("private"), false);

  const failed = await createAdminApi(t, () => {
    throw new Error("private database detail");
  });
  const failedResponse = await failed.request({ token: createToken(userId, "admin") });
  assert.equal(failedResponse.status, 500);
  assert.equal(JSON.stringify(failedResponse.body).includes("private"), false);
});

test("headers, body, and query parameters cannot grant admin access", async (t) => {
  const userId = validUserId();
  const api = await createAdminApi(t, (id) => databaseUser(id, "user"));
  const token = createToken(userId, "user");
  const attempts = [
    { token, path: "/api/admin/me?role=admin" },
    { token, headers: { role: "admin" } },
    { token, method: "POST", body: { role: "admin" } },
  ];

  for (const attempt of attempts) {
    const response = await api.request(attempt);
    assert.equal(response.status, 403);
    assert.deepEqual(response.body, ADMIN_ACCESS_DENIED);
  }
});

test("unauthorized requests do not reach the admin controller or broader API handlers", async (t) => {
  const userId = validUserId();
  const api = await createAdminApi(t, (id) => databaseUser(id, "user"));
  const missing = await api.request();
  const regular = await api.request({
    token: createToken(userId, "user"),
  });

  assert.equal(missing.status, 401);
  assert.equal(regular.status, 403);
  assert.equal(Object.hasOwn(regular.body, "data"), false);
  assert.equal(api.broadRouterCalls, 0);
});

test("unknown admin paths are authorized before the broad API fallback and do not duplicate lookups", async (t) => {
  const userId = validUserId();
  const api = await createAdminApi(t, (id) => databaseUser(id, "admin"));
  const response = await api.request({
    token: createToken(userId, "admin"),
    path: "/api/admin/unknown",
  });

  assert.equal(response.status, 404);
  assert.equal(api.broadRouterCalls, 0);
  assert.deepEqual(api.lookups, [userId]);
});

test("production app handles known and unknown admin routes without reaching the broad /api router", async (t) => {
  const userId = validUserId();
  const token = createToken(userId, "admin");
  const api = await createAdminApi(t, () => databaseUser(userId, "admin"), undefined, createApp());
  const currentAdmin = await api.request({ token });
  assert.equal(currentAdmin.status, 200);
  assert.deepEqual(api.lookups, [userId]);

  const unknown = await api.request({ token, path: "/api/admin/unknown" });
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { success: false, message: "Admin endpoint not found" });
  assert.deepEqual(api.lookups, [userId, userId]);
});

const STATS_PATH = "/api/admin/dashboard/stats";

function stubStatsAggregates(t, error) {
  return [
    [User, { accounts: [], trend: [], recent: [] }],
    [Interview, { categories: [], recent: [] }],
    [Question, { total: [], recent: [] }],
    [InterviewResult, { summary: [], started: [], completed: [] }],
  ].map(([model, result]) => t.mock.method(model, "aggregate", () => ({
    option() { return this; },
    async exec() {
      if (model === InterviewResult && error) throw error;
      return [result];
    },
  })));
}

test("admin stats are served only for a verified administrator and are never cached", async (t) => {
  const userId = validUserId();
  const deletedId = validUserId();
  let currentRole = "user";
  const api = await createAdminApi(t, (id) => id === userId ? databaseUser(id, currentRole) : null);
  const aggregates = stubStatsAggregates(t);

  for (const [token, status] of [
    [undefined, 401],
    ["malformed", 401],
    [createToken(userId, "admin", { expired: true }), 401],
    [createToken(deletedId, "admin"), 401],
    [createToken(userId, "user"), 403],
    [createToken(userId, "admin"), 403],
  ]) {
    const response = await api.request({ token, path: STATS_PATH });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.body.success, false);
    assert.equal(Object.hasOwn(response.body, "data"), false);
  }
  assert.ok(aggregates.every(({ mock }) => mock.callCount() === 0));

  currentRole = "admin";
  const response = await api.request({ token: createToken(userId, "user"), path: STATS_PATH });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(response.body).sort(), ["data", "success"]);
  assert.equal(response.body.success, true);
  assert.equal(response.body.data.timezone, "UTC");
  assert.equal(response.body.data.registrationTrend.length, 30);
  assert.doesNotMatch(JSON.stringify(response.body), /private|userId|email|password|token/i);
  assert.ok(aggregates.every(({ mock }) => mock.callCount() === 1));
  assert.equal(api.broadRouterCalls, 0);
});

test("admin stats fail safely on database and unexpected errors", async (t) => {
  const failures = [
    [Object.assign(new Error("private connection details"), { name: "MongoServerSelectionError" }), 503],
    [new Error("private nested query context", { cause: { code: 50 } }), 503],
    [new Error("private unexpected details"), 500],
  ];
  for (const [error, expected] of failures) {
    await t.test(`returns ${expected} for ${error.name}`, async (subtest) => {
      const userId = validUserId();
      const api = await createAdminApi(subtest, (id) => databaseUser(id, "admin"));
      stubStatsAggregates(subtest, error);
      const response = await api.request({ token: createToken(userId, "admin"), path: STATS_PATH });
      assert.equal(response.status, expected);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(response.body, {
        success: false,
        message: "Failed to retrieve administrator dashboard statistics.",
      });
    });
  }
});

test("both user details routes authorize before target lookup and validate raw inputs", async (t) => {
  const actor = validUserId();
  const target = validUserId();
  const deleted = validUserId();
  let role = "user";
  const api = await createAdminApi(t, (id) => id === actor ? databaseUser(id, role) : null, () => ({}));
  for (const suffix of ["", "/interviews"]) {
    role = "user";
    const path = `${USERS_PATH}/${target}${suffix}`;
    for (const [token, status] of [
      [undefined, 401], ["invalid", 401], [createToken(deleted, "admin"), 401],
      [createToken(actor, "admin"), 403],
    ]) {
      const response = await api.request({ path, token });
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    role = "admin";
    const token = createToken(actor, "user");
    const invalid = suffix ? ["page=1&page=2", "limit%5B%24gt%5D=1", "page=102&limit=100", "limit=101", "page=1.2", "role=admin"] : ["page=1", "%24where=private"];
    for (const badPath of [`${USERS_PATH}/bad${suffix}`, `${USERS_PATH}/%ZZ${suffix}`,
      ...invalid.map((query) => `${path}?${query}`)]) {
      const response = await api.request({ path: badPath, token });
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(response.body, { success: false, message: "Invalid administrator user request." });
    }
    assert.ok(!api.lookups.includes(target));
    const response = await api.request({ path, token });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(response.body, { success: false, message: "User not found." });
    assert.equal(api.lookups.at(-1), target);
    api.lookups.length = 0;
  }
});

test("both user details routes return exact successful envelopes and generic database failures", async (t) => {
  const actor = validUserId();
  const target = validUserId();
  let fail;
  const api = await createAdminApi(t, (id) => databaseUser(id, id === actor ? "admin" : "user"));
  const query = (value) => ({
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    lean() { return this; },
    option() { return this; },
    async exec() { if (fail) throw fail; return value; },
  });
  t.mock.method(Interview, "find", () => query([]));
  t.mock.method(Interview, "countDocuments", () => query(0));
  t.mock.method(InterviewResult, "aggregate", () => query([]));
  const token = createToken(actor, "admin");
  for (const [suffix, data, message] of [
    ["", {
      user: { id: target, name: "Private Name", email: "private@example.test", role: "user", createdAt: null,
        skills: ["private skill"], experience: null, targetRole: null,
        accountStatus: "active", accountStatusVersion: 0, accountStatusChangedAt: null },
      accountManagementAvailable: false,
      interviews: { total: 0, completed: 0, pending: 0 },
      attempts: { total: 0, completed: 0, inProgress: 0, unknownStatus: 0 },
      evaluations: { status: { "not-requested": 0, pending: 0, completed: 0, failed: 0, unknown: 0 },
        averageScore: null, scoredAttempts: 0 },
    }, "Failed to retrieve administrator user details."],
    ["/interviews?page=101&limit=100", {
      interviews: [], pagination: { page: 101, limit: 100, totalRecords: 0, totalPages: 0 },
    }, "Failed to retrieve administrator user interview history."],
  ]) {
    fail = null;
    const path = `${USERS_PATH}/${target}${suffix}`;
    const success = await api.request({ path, token });
    assert.equal(success.status, 200);
    assert.equal(success.headers.get("cache-control"), "no-store");
    assert.deepEqual(success.body, { success: true, data });
    for (const [status, error] of [[500, new Error("private driver message")], [503, { code: 50 }]]) {
      fail = error;
      const response = await api.request({ path, token });
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(response.body, { success: false, message });
    }
  }
});

test("account management availability comes from the shared release gate", async (t) => {
  const actor = validUserId();
  const target = validUserId();
  const api = await createAdminApi(t, (id) => databaseUser(id, id === actor ? "admin" : "user"));
  t.mock.method(InterviewResult, "aggregate", () => ({ option() { return this; }, async exec() { return []; } }));
  const original = { NODE_ENV: process.env.NODE_ENV, ACCOUNT_STATUS_MUTATIONS_ENABLED: process.env.ACCOUNT_STATUS_MUTATIONS_ENABLED };
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const [environment, flag, enabled] of [
    ["production", undefined, false], ["production", "TRUE", false],
    ["development", "true", false], ["production", "true", true],
  ]) {
    process.env.NODE_ENV = environment;
    if (flag === undefined) delete process.env.ACCOUNT_STATUS_MUTATIONS_ENABLED;
    else process.env.ACCOUNT_STATUS_MUTATIONS_ENABLED = flag;
    const res = await api.request({ path: `${USERS_PATH}/${target}`, token: createToken(actor, "admin") });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.accountManagementAvailable, enabled);
  }
});
