import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import bcrypt from "bcrypt";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { createFixedWindowRateLimit } from "../middleware/fixedWindowRateLimit.js";
import { createLoginRateLimit } from "../middleware/loginRateLimit.js";
import User from "../models/User.js";
import { verifyAuthToken } from "../utils/authToken.js";

const genericFailure = { success: false, message: "Invalid email or password" };
const throttled = { success: false, message: "Too many sign-in attempts. Wait and try again." };

test("login limits isolate unrelated clients and expire without renewing on denial", () => {
  let now = 0;
  const limit = createLoginRateLimit(() => now);
  const send = (ip, email, forwarded = "203.0.113.99") => {
    const headers = {};
    const response = {
      set(name, value) { headers[name] = value; },
      status(value) { this.statusCode = value; return this; },
      json(body) { return { status: this.statusCode, headers, body }; },
    };
    return limit({ socket: { remoteAddress: ip }, body: { email }, headers: { "x-forwarded-for": forwarded } },
      response, () => ({ status: 200 }));
  };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal(send("192.0.2.1", " Candidate@example.test ").status, 200);
  }
  const denied = send("192.0.2.2", "candidate@example.test");
  assert.deepEqual(denied, {
    status: 429, headers: { "Retry-After": "300", "Cache-Control": "no-store" }, body: throttled,
  });
  assert.equal(send("192.0.2.2", "unrelated@example.test").status, 200);

  for (let attempt = 0; attempt < 30; attempt += 1) {
    assert.equal(send("::ffff:192.0.2.3", `candidate-${attempt}@example.test`).status, 200);
  }
  assert.equal(send("192.0.2.3", "fresh@example.test", "203.0.113.100").headers["Retry-After"], "60");
  assert.equal(send("192.0.2.4", "fresh@example.test").status, 200);
  now = 60_000;
  assert.equal(send("192.0.2.3", "fresh@example.test").status, 200);
  now = 299_999;
  assert.equal(send("192.0.2.2", "candidate@example.test").headers["Retry-After"], "1");
  now = 300_000;
  assert.equal(send("192.0.2.2", "candidate@example.test").status, 200);
});

test("bounded counters retain live limits at capacity and reclaim expired slots", () => {
  const take = createFixedWindowRateLimit({ limit: 1, windowMs: 60_000, maxKeys: 2 });
  assert.equal(take("one", 0), 0);
  assert.equal(take("two", 1000), 0);
  assert.equal(take("three", 2000), 58_000);
  assert.equal(take("one", 2000), 58_000);
  assert.equal(take("three", 60_000), 0);
  assert.equal(take("two", 60_000), 1000);
});

test("HTTP login preserves signed sessions and limits known and unknown identities before bcrypt", async (t) => {
  const priorSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "login-rate-limit-test-fixture";
  t.after(() => {
    if (priorSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = priorSecret;
  });
  const user = {
    _id: new mongoose.Types.ObjectId(), name: "Test Candidate", role: "user",
    email: "candidate@example.test", password: "synthetic-stored-hash",
  };
  const lookup = t.mock.method(User, "findOne", ({ email }) => ({
    lean: async () => email === user.email ? user : null,
  }));
  const compare = t.mock.method(bcrypt, "compare", async (password, hash) =>
    hash === user.password && password === "correct-fixture-password");
  const server = createServer(createApp());
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve, reject) =>
    server.close((error) => error ? reject(error) : resolve())));
  const login = async (email, password = "incorrect-fixture-password") => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.6" },
      body: JSON.stringify({ email, password }),
    });
    return { status: response.status, retryAfter: response.headers.get("retry-after"), body: await response.json() };
  };

  const success = await login(" Candidate@EXAMPLE.test ", "correct-fixture-password");
  assert.equal(success.status, 200);
  assert.deepEqual(success.body.user, { id: String(user._id), name: user.name, email: user.email, role: "user" });
  assert.equal(verifyAuthToken(success.body.token).userId, String(user._id));
  for (const [email, count] of [[user.email, 9], ["unknown@example.test", 10]]) {
    for (let attempt = 0; attempt < count; attempt += 1) {
      assert.deepEqual(await login(email), { status: 401, retryAfter: null, body: genericFailure });
    }
    const response = await login(email, "correct-fixture-password");
    assert.equal(response.status, 429);
    assert.match(response.retryAfter, /^\d+$/);
    assert.ok(Number(response.retryAfter) > 0 && Number(response.retryAfter) <= 300);
    assert.deepEqual(response.body, throttled);
  }
  assert.equal(lookup.mock.callCount(), 20);
  assert.equal(compare.mock.callCount(), 20);
  for (const call of compare.mock.calls.slice(10)) assert.match(call.arguments[1], /^\$2b\$12\$/);
  assert.equal((await login({ email: user.email })).status, 400);
  assert.equal(compare.mock.callCount(), 20);
});
