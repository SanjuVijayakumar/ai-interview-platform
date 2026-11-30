import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/User.js";
import { loginUser, registerUser, updateUserProfile } from "../controllers/authController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import { readAccountState } from "../utils/accountState.js";

const password = "synthetic-test-password";
const genericFailure = { success: false, message: "Invalid email or password" };

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test("schema defaults and account validation distinguish missing, malformed and transitioned state", async () => {
  const user = new User({ name: "Test", email: "test@example.test", password });
  await user.validate();
  assert.equal(user.accountStatus, "active");
  assert.equal(user.authVersion, 0);
  assert.equal(user.accountStatusVersion, 0);
  assert.equal(user.accountStatusChangedAt, null);
  assert.deepEqual(readAccountState({}), { accountStatus: "active", authVersion: 0 });

  for (const state of [
    { accountStatus: null },
    { accountStatus: "suspended" },
    { authVersion: undefined },
    { authVersion: null },
    { authVersion: true },
    { authVersion: -1 },
    { authVersion: 0.1 },
    { authVersion: Number.MAX_SAFE_INTEGER + 1 },
    { accountStatusVersion: null },
    { accountStatus: "active", accountStatusVersion: 1, authVersion: 1 },
    { accountStatus: "active", accountStatusVersion: 1, authVersion: 1, accountStatusChangedAt: new Date(NaN) },
    { accountStatus: "active", accountStatusVersion: 1, authVersion: 1, accountStatusChangedAt: new Date().toISOString() },
    { accountStatus: "active", accountStatusVersion: 1, authVersion: 0, accountStatusChangedAt: new Date() },
    { accountStatusVersion: 1, authVersion: 1, accountStatusChangedAt: new Date() },
  ]) assert.equal(readAccountState(state), null);
});

test("registration and profile writes ignore privileged fields and preserve response contracts", async (t) => {
  const privileged = {
    role: "admin",
    authVersion: 20,
    accountStatusVersion: 19,
    accountStatus: "suspended",
    accountStatusChangedAt: new Date(),
  };
  const userId = new mongoose.Types.ObjectId();
  const authSession = { userId: String(userId), authVersion: 0, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
  t.mock.method(User, "findOne", async () => null);
  let persisted;
  t.mock.method(User, "create", async (data) => {
    persisted = data;
    return { _id: userId, ...data };
  });
  const email = "person@example.test";
  const registered = response();
  await registerUser({ body: { ...privileged, email, name: "Person", password } }, registered);
  assert.equal(registered.statusCode, 201);
  assert.equal(persisted.role, "user");
  assert.equal(persisted.accountStatus, "active");
  assert.equal(persisted.authVersion, 0);
  assert.equal(persisted.accountStatusVersion, 0);
  assert.equal(persisted.accountStatusChangedAt, null);
  assert.deepEqual(registered.body.user, { id: userId, email, name: "Person", role: "user" });

  const profile = new User({ _id: userId, ...persisted });
  let saves = 0;
  t.mock.method(profile, "save", async () => { saves += 1; });
  t.mock.method(User, "findById", (_id, _projection, options) => ({
    select: () => options ? { lean: async () => ({ _id: userId, role: "user" }) } : Promise.resolve(profile),
  }));
  const updated = response();
  await updateUserProfile({
    user: { userId },
    authSession,
    body: { ...privileged, _id: new mongoose.Types.ObjectId(), email: "other@example.test", password: "replacement", name: "Updated" },
  }, updated);
  assert.equal(updated.statusCode, 200);
  assert.equal(saves, 1);
  assert.deepEqual(updated.body.user, {
    id: userId, email, name: "Updated", role: "user", skills: [], experience: 0, targetRole: "",
  });
  for (const field of Object.keys(privileged)) assert.equal(profile[field], persisted[field]);
  assert.equal(profile.password, persisted.password);
});

const mongoTestUri = process.env.MONGO_TEST_URI;
test("MongoDB authentication validates raw BSON and revokes a login racing a status transition", {
  skip: mongoTestUri ? false : "Set MONGO_TEST_URI to a dedicated test database",
}, async (t) => {
  const database = decodeURIComponent(new URL(mongoTestUri).pathname.slice(1));
  assert.match(database, /(^|[-_])test($|[-_])/i);
  const oldSecret = process.env.JWT_SECRET;
  const oldExpiration = process.env.JWT_EXPIRES_IN;
  const secret = "synthetic-account-auth-test-secret";
  process.env.JWT_SECRET = secret;
  process.env.JWT_EXPIRES_IN = "30m";
  const userId = new mongoose.Types.ObjectId();
  await mongoose.connect(mongoTestUri);
  t.after(async () => {
    try {
      await User.collection.deleteOne({ _id: userId });
    } finally {
      await mongoose.disconnect();
      if (oldSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = oldSecret;
      if (oldExpiration === undefined) delete process.env.JWT_EXPIRES_IN;
      else process.env.JWT_EXPIRES_IN = oldExpiration;
    }
  });
  const email = `${randomUUID()}@example.test`;
  const passwordHash = await bcrypt.hash(password, 4);
  await User.collection.insertOne({ _id: userId, email, name: "Legacy User", password: passwordHash, role: "user" });

  async function login(input = { email, password }) {
    const res = response();
    await loginUser({ body: input }, res);
    return res;
  }

  async function authenticate(token) {
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = response();
    let nextCalls = 0;
    await authMiddleware(req, res, () => { nextCalls += 1; });
    assert.equal(nextCalls, Number(res.statusCode === 200));
    return res.statusCode;
  }

  const legacy = await login();
  assert.equal(legacy.statusCode, 200);
  assert.deepEqual(legacy.body.user, { id: userId, email, name: "Legacy User", role: "user" });
  const verified = jwt.verify(legacy.body.token, secret, {
    algorithms: ["HS256"], issuer: "prepx", audience: "prepx-api",
  });
  assert.equal(verified.authVersion, 0);
  assert.equal(verified.tokenVersion, 1);
  assert.equal(verified.userId, String(userId));
  assert.equal(verified.role, "user");
  assert.equal(verified.exp - verified.iat, 1800);
  assert.match(verified.jti, /^[\da-f-]{36}$/);
  assert.notEqual(jwt.decode((await login()).body.token).jti, verified.jti);
  assert.equal(await authenticate(legacy.body.token), 200);

  const filter = { _id: userId };
  const updated = response();
  await updateUserProfile({
    user: { userId },
    authSession: { userId: String(userId), authVersion: 0, expiresAt: verified.exp },
    body: { targetRole: "Engineer" },
  }, updated);
  assert.equal(updated.statusCode, 200);
  const stored = await User.collection.findOne(filter);
  for (const field of ["accountStatus", "accountStatusChangedAt", "accountStatusVersion", "authVersion"]) {
    assert.equal(Object.hasOwn(stored, field), false);
  }
  const { BSONSymbol, Decimal128, Long, Int32 } = mongoose.mongo.BSON;
  for (const [field, value] of [
    ["accountStatus", null],
    ["accountStatus", new BSONSymbol("active")],
    ["authVersion", "0"],
    ["authVersion", null],
    ["authVersion", Decimal128.fromString("0")],
    ["authVersion", Long.MAX_VALUE],
    ["accountStatusVersion", null],
  ]) {
    await User.collection.updateOne(filter, { $set: { [field]: value } });
    const rejected = await login();
    assert.equal(rejected.statusCode, 401);
    assert.deepEqual(rejected.body, genericFailure);
    assert.equal(await authenticate(legacy.body.token), 401);
    await User.collection.updateOne(filter, { $unset: { [field]: "" } });
  }
  assert.deepEqual((await login({ email, password: "incorrect" })).body, genericFailure);
  assert.deepEqual((await login({ email: "missing@example.test", password })).body, genericFailure);

  const compare = bcrypt.compare;
  const comparison = t.mock.method(bcrypt, "compare", async (...args) => {
    const matches = await compare(...args);
    await User.collection.updateOne(filter, {
      $set: {
        accountStatus: "suspended",
        accountStatusChangedAt: new Date(),
        accountStatusVersion: new Int32(1),
        authVersion: Long.ONE,
      },
    });
    return matches;
  });
  const racing = await login();
  comparison.mock.restore();
  assert.equal(racing.statusCode, 200);
  assert.equal(jwt.decode(racing.body.token).authVersion, 0);
  const suspended = await login();
  assert.equal(suspended.statusCode, 401);
  assert.deepEqual(suspended.body, genericFailure);
  assert.equal(await authenticate(racing.body.token), 401);

  await User.collection.updateOne(filter, {
    $set: { accountStatus: "active", accountStatusChangedAt: new Date() },
    $inc: { accountStatusVersion: 1, authVersion: 1 },
  });
  assert.equal(await authenticate(legacy.body.token), 401);
  assert.equal(await authenticate(racing.body.token), 401);
  const fresh = await login();
  assert.equal(fresh.statusCode, 200);
  assert.equal(jwt.decode(fresh.body.token).authVersion, 2);
  assert.equal(await authenticate(fresh.body.token), 200);
});
