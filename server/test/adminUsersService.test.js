import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import User from "../models/User.js";
import { getAdminUsers, parseAdminUsersQuery } from "../services/adminUsersService.js";

const fields = { _id: 1, name: 1, email: 1, role: 1, createdAt: 1, accountStatus: 1,
  authVersion: 1, accountStatusVersion: 1, accountStatusChangedAt: 1 };
const queryOptions = { collation: { locale: "simple" }, maxTimeMS: 3_000 };
const id = (suffix) => new mongoose.Types.ObjectId(suffix.toString().padStart(24, "0"));

test("listing query validation applies defaults and enforces inclusive bounds", () => {
  assert.deepEqual(parseAdminUsersQuery(""), {
    page: 1, limit: 25, search: "", role: undefined, sortBy: "createdAt", sortOrder: "desc",
  });
  assert.equal(parseAdminUsersQuery("page=101&limit=100").page, 101);
  assert.equal(parseAdminUsersQuery("page=10001&limit=1").limit, 1);
  assert.equal(parseAdminUsersQuery("page=10002&limit=1"), null);
  assert.equal(parseAdminUsersQuery("limit=0"), null);
  assert.equal(parseAdminUsersQuery("page=1%0A"), null);
  assert.equal(parseAdminUsersQuery("?page=1"), null);
  assert.equal(parseAdminUsersQuery("search=" + "a".repeat(100)).search.length, 100);
  assert.equal(parseAdminUsersQuery("search=%20a%20").search, "a");
  assert.equal(parseAdminUsersQuery("search=++").search, "");
  assert.equal(parseAdminUsersQuery("accountStatus=suspended").accountStatus, "suspended");
  for (const query of ["accountStatus=", "accountStatus=unknown", "accountStatus=active&accountStatus=suspended"]) {
    assert.equal(parseAdminUsersQuery(query), null);
  }
});

test("listing builds matching bounded queries and escapes regex syntax", async () => {
  const punctuation = ".*+?^${}()|[]\\";
  const query = parseAdminUsersQuery(new URLSearchParams({
    page: "101", limit: "100", search: punctuation, role: "admin", sortBy: "email", sortOrder: "asc",
  }).toString());
  let countFilter;
  const model = {
    countDocuments(filter, options) {
      countFilter = filter;
      assert.deepEqual(options, queryOptions);
      return { async exec() { return 31; } };
    },
    find(filter, projection, options) {
      assert.deepEqual(filter, countFilter);
      assert.deepEqual(projection, fields);
      assert.deepEqual(options, { ...queryOptions, promoteValues: false });
      assert.equal(filter.role, "admin");
      assert.deepEqual(Object.keys(filter), ["role", "$or"]);
      for (const pattern of [filter.$or[0].name, filter.$or[1].email]) {
        assert.equal(pattern.flags, "i");
        assert.equal(pattern.test(`prefix${punctuation}suffix`), true);
        assert.equal(pattern.test("anything else"), false);
      }
      return {
        sort(value) { assert.deepEqual(value, { email: 1, _id: 1 }); return this; },
        skip(value) { assert.equal(value, 10_000); return this; },
        limit(value) { assert.equal(value, 100); return this; },
        lean() { return this; },
        async exec() { return []; },
      };
    },
  };
  assert.deepEqual(await getAdminUsers(query, model), {
    users: [], pagination: { page: 101, limit: 100, totalRecords: 31, totalPages: 1 },
  });
});

test("listing maps malformed legacy fields to null and preserves row counts", async () => {
  const model = {
    countDocuments(filter) {
      assert.deepEqual(filter, {});
      return { async exec() { return 3; } };
    },
    find() {
      return {
        sort(value) { assert.deepEqual(value, { createdAt: -1, _id: -1 }); return this; },
        skip(value) { assert.equal(value, 0); return this; },
        limit(value) { assert.equal(value, 25); return this; },
        lean() { return this; },
        async exec() {
          return [
            { _id: "invalid", name: ["name"], email: "invalid", role: "owner", createdAt: new Date(NaN) },
            { _id: id(1), name: "  ", email: { address: "person@example.test" }, role: ["admin"], createdAt: "2026-01-01" },
            { _id: id(2), password: "hash", updatedAt: new Date() },
          ];
        },
      };
    },
  };
  const result = await getAdminUsers(parseAdminUsersQuery(""), model);
  const empty = { id: null, name: null, email: null, role: null, createdAt: null, accountStatus: "active" };
  assert.deepEqual(result, {
    users: [empty, { ...empty, id: id(1).toHexString() }, { ...empty, id: id(2).toHexString() }],
    pagination: { page: 1, limit: 25, totalRecords: 3, totalPages: 1 },
  });
});

const mongoTestUri = process.env.MONGO_TEST_URI;

test("MongoDB listing matches literals, sorts pages, and inspects query plans", {
  skip: mongoTestUri ? false : "Set MONGO_TEST_URI to a dedicated test database",
}, async (t) => {
  const databaseName = decodeURIComponent(new URL(mongoTestUri).pathname.slice(1));
  assert.match(databaseName, /(^|[-_])test($|[-_])/i);
  const connection = await mongoose.createConnection(mongoTestUri, {
    autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 5_000,
  }).asPromise();
  const model = connection.model("ListingUser", User.schema, `admin_users_${randomUUID().replaceAll("-", "")}`);
  t.after(async () => {
    try {
      await model.collection.drop().catch((error) => { if (error.code !== 26) throw error; });
    } finally {
      await connection.close();
    }
  });

  const earlier = new Date("2026-01-01T00:00:00Z");
  const later = new Date("2026-01-02T00:00:00Z");
  await model.collection.insertMany([
    { _id: id(1), name: "zeta", email: "a+team@example.test", role: "user", createdAt: later },
    { _id: id(2), name: "Beta [QA]", email: "b@example.test", role: "admin", createdAt: earlier, password: "fixture-hash" },
    { _id: id(3), name: "Beta [QA]", email: "c@example.test", role: "user", createdAt: earlier },
    { _id: id(4), name: "beta QA", email: "d@example.test", role: "user", createdAt: later },
    { _id: id(5), name: [], email: "bad", role: "obsolete", createdAt: "bad" },
  ]);

  let pageQuery;
  const observedModel = {
    countDocuments: model.countDocuments.bind(model),
    find(...args) {
      pageQuery = model.find(...args);
      return pageQuery;
    },
  };
  const list = (query = "") => getAdminUsers(parseAdminUsersQuery(query), observedModel);
  const ids = (result) => result.users.map((row) => row.id);
  const hex = (values) => values.map((value) => id(value).toHexString());
  const explain = async (label) => {
    const { executionStats, queryPlanner } = await pageQuery.clone().explain("executionStats").exec();
    const stages = [];
    function collectStages(plan) {
      if (!plan || typeof plan !== "object") return;
      if (plan.stage) stages.push(plan.stage);
      Object.values(plan).forEach(collectStages);
    }
    collectStages(queryPlanner.winningPlan.queryPlan ?? queryPlanner.winningPlan);
    t.diagnostic(`${label}: ${stages.join(" → ")}, docs examined ${executionStats.totalDocsExamined}, returned ${executionStats.nReturned}`);
    assert.ok(stages.length);
  };

  const defaultPage = await list();
  await explain("Default listing");
  assert.deepEqual(ids(defaultPage), hex([4, 1, 3, 2, 5]));
  assert.deepEqual(defaultPage.users[4], { id: id(5).toHexString(), name: null, email: null, role: null, createdAt: null, accountStatus: "active" });
  assert.deepEqual(ids(await list("search=%5Bqa%5D")), hex([3, 2]));
  assert.deepEqual(ids(await list("search=A%2BTEAM%40EXAMPLE")), hex([1]));
  const combined = await list("search=BETA&role=admin");
  await explain("Role and substring");
  assert.deepEqual(combined.users, [{
    id: id(2).toHexString(), name: "Beta [QA]", email: "b@example.test", role: "admin",
    createdAt: earlier.toISOString(),
    accountStatus: "active",
  }]);
  assert.equal(combined.pagination.totalRecords, 1);

  for (const [sortBy, ascending] of [
    ["createdAt", [2, 3, 1, 4]], ["name", [2, 3, 4, 1]],
    ["email", [1, 2, 3, 4]], ["role", [2, 1, 3, 4]],
  ]) {
    for (const sortOrder of ["asc", "desc"]) {
      const base = `search=example.test&sortBy=${sortBy}&sortOrder=${sortOrder}&limit=2`;
      const first = await list(base);
      const second = await list(`${base}&page=2`);
      assert.deepEqual([...ids(first), ...ids(second)], hex(sortOrder === "asc" ? ascending : ascending.toReversed()));
      assert.deepEqual(second.pagination, { page: 2, limit: 2, totalRecords: 4, totalPages: 2 });
      assert.deepEqual((await list(`${base}&page=3`)).users, []);
    }
  }
  assert.deepEqual(await list("search=missing"), {
    users: [], pagination: { page: 1, limit: 25, totalRecords: 0, totalPages: 0 },
  });

  const { BSONSymbol, Decimal128, Long } = mongoose.mongo.BSON;
  const transitioned = { authVersion: Long.ONE, accountStatusVersion: Long.ONE, accountStatusChangedAt: later };
  await model.collection.insertMany([
    { _id: id(6), role: "user", accountStatus: "suspended", ...transitioned },
    { _id: id(7), role: "user", accountStatus: null },
    { _id: id(8), role: "user", accountStatus: new BSONSymbol("active") },
    { _id: id(9), role: "user", authVersion: "0" },
    { _id: id(10), role: "user", authVersion: Decimal128.fromString("0") },
    { _id: id(11), role: "user", accountStatus: "suspended" },
    { _id: id(12), role: "user", accountStatus: "active", ...transitioned },
    { _id: id(13), role: "user", ...transitioned },
    { _id: id(14), role: "user", authVersion: 1.5 },
    { _id: id(15), role: "user", authVersion: Infinity },
    { _id: id(16), role: "user", authVersion: NaN },
  ]);
  const statuses = new Map((await list()).users.map((row) => [row.id, row.accountStatus]));
  assert.deepEqual(ids(await list("accountStatus=suspended")), hex([6]));
  for (const value of [7, 8, 9, 10, 11, 13, 14, 15, 16]) assert.equal(statuses.get(id(value).toHexString()), "unknown");
  const filtered = "accountStatus=active&role=user&sortBy=createdAt&sortOrder=desc&limit=2";
  assert.deepEqual(ids(await list(filtered)), hex([4, 1]));
  const tail = await list(`${filtered}&page=2`);
  assert.deepEqual(ids(tail), hex([3, 12]));
  assert.deepEqual(tail.pagination, { page: 2, limit: 2, totalRecords: 4, totalPages: 2 });
});
