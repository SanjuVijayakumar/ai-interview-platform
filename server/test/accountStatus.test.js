import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import test from "node:test";
import bcrypt from "bcrypt";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/User.js";
import AccountStatusAudit from "../models/AccountStatusAudit.js";
import adminRoutes from "../routes/adminRoutes.js";
import { createAccountStatusRateLimit } from "../middleware/accountStatusRateLimit.js";
import { mutateAccountStatus } from "../services/accountStatusService.js";
import { exportAccountStatusAuditBatch } from "../services/accountStatusAuditExporter.js";
import { OUTBOX_CAPACITY, RECEIPT_WINDOW_MS } from "../services/accountStatusStorage.js";
import { issueAuthToken } from "../utils/authToken.js";
import { issueAdminReauth, verifyAdminReauth } from "../utils/adminReauth.js";
import { digestReason } from "../utils/accountStatusRequest.js";

const SECRET = "isolated-account-status-test-secret";
const PASSWORD = "synthetic-4-test-password";
const REASON = "Policy violation 🛡";
const id = () => new mongoose.Types.ObjectId();

function operation(targetId, overrides = {}) {
  const value = { targetId: String(targetId), key: randomUUID(), action: "suspend", expectedVersion: 0, reason: REASON, ...overrides };
  return { ...value, reasonDigest: digestReason(value.reason) };
}

test("reauth proof binds every attribute and expires after five minutes", (t) => {
  const original = process.env.JWT_SECRET;
  process.env.JWT_SECRET = SECRET;
  t.after(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });
  const actorId = String(id());
  const session = jwt.decode(issueAuthToken({ userId: actorId, role: "admin", authVersion: 3 }));
  const context = { jti: session.jti, authVersion: session.authVersion, expiresAt: session.exp };
  const request = operation(id());
  const { proof, expiresAt } = issueAdminReauth(actorId, context, request);
  const claims = jwt.decode(proof);
  assert.equal(claims.exp - claims.iat, 300);
  assert.equal(expiresAt, new Date(claims.exp * 1000).toISOString());
  assert.doesNotMatch(JSON.stringify(claims), /Policy violation|synthetic-4-test-password/);
  assert.doesNotThrow(() => verifyAdminReauth(actorId, context, { ...request, proof }));
  for (const [actor, bearer, changes] of [
    [String(id()), context, {}],
    [actorId, { ...context, jti: randomUUID() }, {}],
    [actorId, { ...context, authVersion: 4 }, {}],
    [actorId, context, { targetId: String(id()) }],
    [actorId, context, { action: "reactivate" }],
    [actorId, context, { key: randomUUID() }],
    [actorId, context, { expectedVersion: 1 }],
    [actorId, context, { reasonDigest: digestReason("another reason") }],
  ]) {
    assert.throws(() => verifyAdminReauth(actor, bearer, { ...request, ...changes, proof }), { code: "REAUTH_REQUIRED" });
  }
  const proofKey = createHmac("sha256", SECRET).update(claims.aud).digest();
  const expired = jwt.sign({ ...claims, iat: claims.iat - 301, exp: claims.iat - 1 }, proofKey);
  assert.throws(() => verifyAdminReauth(actorId, context, { ...request, proof: expired }), { code: "REAUTH_REQUIRED" });
});

test("rate limiter is bounded per actor and resets the fixed window", () => {
  const allow = createAccountStatusRateLimit(2);
  assert.equal(allow("one", 0), true);
  assert.equal(allow("one", 1), true);
  assert.equal(allow("one", 59_999), false);
  assert.equal(allow("one", 60_000), true);
  for (let i = 1; i < 2048; i += 1) assert.equal(allow(String(i), 60_000), true);
  assert.equal(allow("over-capacity", 60_001), false);
  assert.equal(allow("over-capacity", 120_000), true);
});

const mongoTestUri = process.env.MONGO_TEST_URI;
test("standalone MongoDB account management", {
  skip: mongoTestUri ? false : "Set MONGO_TEST_URI to a dedicated standalone test database",
}, async (t) => {
  const uri = new URL(mongoTestUri);
  assert.match(decodeURIComponent(uri.pathname.slice(1)), /(^|[-_])test($|[-_])/i);
  uri.pathname = `/prepx_status_test_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const originalEnv = Object.fromEntries(["JWT_SECRET", "JWT_EXPIRES_IN", "NODE_ENV", "ACCOUNT_STATUS_MUTATIONS_ENABLED"]
    .map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.JWT_SECRET = SECRET;
  delete process.env.JWT_EXPIRES_IN;
  await mongoose.connect(uri.toString(), { autoIndex: false, autoCreate: false, monitorCommands: true });
  t.after(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const hello = await mongoose.connection.db.command({ hello: 1 });
  assert.equal(hello.setName, undefined);
  assert.notEqual(hello.msg, "isdbgrid");
  await AccountStatusAudit.createCollection();
  const writeConcerns = [];
  mongoose.connection.getClient().on("commandStarted", ({ command }) => {
    if (command.insert === "account_status_audit") writeConcerns.push(command.writeConcern);
    if (command.update && command.updates.some(({ q, u }) => q.$expr && (
      Array.isArray(u) || u.$set?.accountStatusOutbox || u.$set?.accountStatusReceiptFence ||
      u.$set?.accountStatusOutboxFence || u.$set?.deliveryFence
    ))) {
      writeConcerns.push(command.writeConcern);
    }
  });

  const app = express();
  app.use("/api/admin", adminRoutes);
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/admin`;
  const logs = [];
  t.mock.method(console, "warn", (...args) => logs.push(args));
  const password = await bcrypt.hash(PASSWORD, 4);

  async function account(role = "user", fields = {}) {
    const _id = id();
    await User.collection.insertOne({ _id, role, password, email: `${_id}@example.test`, ...fields });
    return _id;
  }
  async function scenario(fields) {
    const actorId = String(await account("admin"));
    const targetId = await account("user", fields);
    const token = issueAuthToken({ userId: actorId, role: "admin", authVersion: 0 });
    const { jti, exp } = jwt.decode(token);
    return { actorId, targetId, token, session: { jti, authVersion: 0, expiresAt: exp } };
  }
  function withProof(actor, op) {
    return { ...op, proof: issueAdminReauth(actor.actorId, actor.session, op).proof };
  }
  async function request(actor, op, { route = op.action, body, key = op.key, proof = op.proof, suffix = "", token = actor.token } = {}) {
    const res = await fetch(`${base}/users/${op.targetId}/${route}${suffix}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(key && { "Idempotency-Key": key }),
        ...(proof && { "X-Admin-Reauth": proof }),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: typeof body === "string" ? body : JSON.stringify(body ?? {
        reason: op.reason, expectedVersion: op.expectedVersion, confirm: true,
      }),
    });
    assert.equal(res.headers.get("cache-control"), "no-store");
    return { status: res.status, ...await res.json() };
  }
  async function stepUp(actor, op, password = PASSWORD) {
    return request(actor, op, { route: "account-status/step-up", body: {
      password, action: op.action, reason: op.reason, expectedVersion: op.expectedVersion,
    } });
  }
  async function assertError(promise, status, code) {
    const res = await promise;
    assert.equal(res.status, status);
    assert.equal(res.success, false);
    assert.equal(res.code, code);
  }

  await t.test("release gates and authorization run before target lookup and JSON parsing", async (t) => {
    const actor = await scenario();
    const op = withProof(actor, operation(actor.targetId));
    const reads = t.mock.method(User.collection, "findOne");
    delete process.env.ACCOUNT_STATUS_MUTATIONS_ENABLED;
    process.env.NODE_ENV = "production";
    await assertError(request(actor, op), 503, "TEMPORARILY_UNAVAILABLE");
    process.env.ACCOUNT_STATUS_MUTATIONS_ENABLED = "true";
    process.env.NODE_ENV = "development";
    await assertError(stepUp(actor, op), 503, "TEMPORARILY_UNAVAILABLE");
    process.env.NODE_ENV = "production";
    await assertError(request(actor, op, { token: null, body: "{" }), 401, undefined);
    await assertError(request(actor, op, { token: op.proof }), 401, undefined);
    const regularToken = issueAuthToken({ userId: String(actor.targetId), role: "user", authVersion: 0 });
    await assertError(request(actor, op, { token: regularToken }), 403, undefined);
    await assertError(request(actor, op, { proof: null }), 428, "REAUTH_REQUIRED");
    // The regular bearer lookup may read its own identity. No service target read requests outbox data.
    assert.equal(reads.mock.calls.some(({ arguments: [, options] }) => options.projection.accountStatusOutbox), false);
  });

  await t.test("strict request validation, wrong passwords, self/admin protection, and rate limiting", async () => {
    const actor = await scenario();
    const op = operation(actor.targetId);
    await assertError(request(actor, op, { suffix: "?unused=1" }), 400, "INVALID_REQUEST");
    await assertError(request(actor, op, { key: "bad" }), 400, "INVALID_REQUEST");
    await assertError(request(actor, { ...op, targetId: "bad" }), 400, "INVALID_REQUEST");
    await assertError(request(actor, { ...op, targetId: "%ZZ" }), 400, "INVALID_REQUEST");
    await assertError(request(actor, op, { body: "{" }), 400, "INVALID_REQUEST");
    for (const body of [
      { reason: REASON, expectedVersion: 0, confirm: true, role: "admin" },
      { reason: REASON, expectedVersion: "0", confirm: true },
      { reason: "bad\n", expectedVersion: 0, confirm: true },
      { reason: "🛡".repeat(501), expectedVersion: 0, confirm: true },
      { reason: REASON, expectedVersion: 0, confirm: 1 },
    ]) await assertError(request(actor, op, { body }), 400, "INVALID_REQUEST");
    await assertError(stepUp(actor, op, "wrong-password-private"), 422, "REAUTH_FAILED");
    const current = await fetch(`${base}/me`, { headers: { Authorization: `Bearer ${actor.token}` } });
    assert.equal(current.status, 200);
    for (let i = 0; i < 4; i += 1) assert.equal((await stepUp(actor, op)).status, 200);
    await assertError(stepUp(actor, op), 429, "RATE_LIMITED");
    for (const target of [actor.actorId, await account("admin"), await account("support")]) {
      await assertError(request(actor, withProof(actor, operation(target))), 409, "TARGET_INELIGIBLE");
    }
    await assertError(request(actor, withProof(actor, operation(id()))), 404, "USER_NOT_FOUND");
    assert.doesNotMatch(JSON.stringify(logs), /wrong-password-private|Policy violation|eyJhbGci/);
  });

  await t.test("legacy suspension, concurrent replay and conflict, audit shape, and reactivation", async () => {
    const actor = await scenario();
    const target = actor.targetId;
    const older = issueAuthToken({ userId: String(target), role: "user", authVersion: 0 });
    const suspend = operation(target, { reason: `  ${REASON}  ` });
    const step = await stepUp(actor, suspend);
    assert.equal(step.status, 200);
    assert.deepEqual(Object.keys(step.data).sort(), ["expiresAt", "proof"]);
    const retried = { ...suspend, proof: step.data.proof };
    const [first, second] = await Promise.all([request(actor, retried), request(actor, retried)]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual([first.data.replayed, second.data.replayed].sort(), [false, true]);
    assert.deepEqual({ ...first.data, replayed: true }, { ...second.data, replayed: true });
    assert.deepEqual(Object.keys(first.data).sort(), [
      "accountStatus", "accountStatusVersion", "auditEventId", "changedAt",
      "previousStatus", "replayed", "requestId", "userId",
    ]);

    const stored = await User.collection.findOne({ _id: target });
    assert.equal(stored.accountStatus, "suspended");
    assert.equal(stored.authVersion, 1);
    assert.equal(stored.accountStatusVersion, 1);
    assert.equal(stored.accountStatusReceipts.length, 1);
    assert.deepEqual(stored.accountStatusOutbox, [{
      eventId: first.data.auditEventId, actorId: actor.actorId, targetId: String(target),
      action: "suspend", timestamp: new Date(first.data.changedAt), reason: REASON,
      previousStatus: "active", accountStatus: "suspended", requestId: first.data.requestId, outcome: "success",
    }]);
    assert.doesNotMatch(JSON.stringify(stored.accountStatusReceipts), /Policy violation|example.test|eyJhbGci/);
    const conflict = withProof(actor, operation(target, { key: suspend.key, action: "reactivate", expectedVersion: 1 }));
    await assertError(request(actor, conflict), 409, "IDEMPOTENCY_CONFLICT");

    const reactivate = withProof(actor, operation(target, { action: "reactivate", expectedVersion: 1 }));
    const other = withProof(actor, operation(target, { action: "reactivate", expectedVersion: 1 }));
    const results = await Promise.all([request(actor, reactivate), request(actor, other)]);
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409]);
    assert.equal(results.find(({ status }) => status === 409).code, "STATUS_CONFLICT");
    const updated = await User.collection.findOne({ _id: target });
    assert.equal(updated.accountStatus, "active");
    assert.equal(updated.authVersion, 2);
    assert.equal(updated.accountStatusVersion, 2);
    assert.equal(updated.accountStatusOutbox.length, 2);
    await assertError(request(actor, retried, { token: older }), 401, undefined);
    const recent = issueAuthToken({ userId: String(target), role: "user", authVersion: 2 });
    await assertError(request(actor, retried, { token: recent }), 403, undefined);
    assert.equal((await request(actor, retried)).data.accountStatus, "suspended");
    const replacementToken = issueAuthToken({ userId: actor.actorId, role: "admin", authVersion: 0 });
    await assertError(request(actor, retried, { token: replacementToken }), 428, "REAUTH_REQUIRED");
    const newSession = { ...actor, token: replacementToken };
    const renewed = await stepUp(newSession, suspend);
    assert.equal(renewed.status, 200);
    const replay = await request(newSession, { ...suspend, proof: renewed.data.proof });
    assert.deepEqual(replay.data, { ...first.data, replayed: true });
  });

  await t.test("competing payloads using the same key commit only one transition and audit event", async () => {
    const actor = await scenario();
    const first = withProof(actor, operation(actor.targetId));
    const second = withProof(actor, operation(actor.targetId, { key: first.key, reason: "Different justification" }));
    const changes = await Promise.all([request(actor, first), request(actor, second)]);
    assert.deepEqual(changes.map(({ status }) => status).sort(), [200, 409]);
    assert.equal(changes.find(({ status }) => status === 409).code, "IDEMPOTENCY_CONFLICT");
    const target = await User.collection.findOne({ _id: actor.targetId });
    assert.equal(target.accountStatusOutbox.length, 1);
    assert.equal(target.accountStatusReceipts.length, 1);
    assert.equal(target.authVersion, 1);
  });

  await t.test("size headroom, target role races, and mutation rate limiting fail closed", async () => {
    const actor = await scenario({ padding: Buffer.alloc(16 * 1024 * 1024 - 1024) });
    const op = withProof(actor, operation(actor.targetId));
    await assertError(request(actor, op), 503, "TEMPORARILY_UNAVAILABLE");
    const filter = { _id: actor.targetId };
    assert.equal((await User.collection.findOne(filter, { projection: { accountStatus: 1 } })).accountStatus, undefined);
    await User.collection.updateOne(filter, { $unset: { padding: "" } });

    const concurrentRoleChange = {
      findOne: (...args) => User.collection.findOne(...args),
      async updateOne(...args) {
        assert.equal(args[0].role, "user");
        await User.collection.updateOne(filter, { $set: { role: "admin" } });
        return User.collection.updateOne(...args);
      },
    };
    await assert.rejects(mutateAccountStatus({ ...actor, operation: op, collection: concurrentRoleChange }),
      { code: "TARGET_INELIGIBLE" });
    assert.equal((await User.collection.findOne(filter)).accountStatusOutbox, undefined);
    for (let i = 0; i < 14; i += 1) await assertError(request(actor, op), 409, "TARGET_INELIGIBLE");
    await assertError(request(actor, op), 429, "RATE_LIMITED");
  });

  await t.test("stale actor, malformed BSON, overflow, capacity, and expired receipts", async () => {
    const actor = await scenario({ authVersion: "0" });
    const op = withProof(actor, operation(actor.targetId));
    await assertError(request(actor, op), 409, "TARGET_INELIGIBLE");
    await User.collection.updateOne({ _id: actor.targetId }, { $set: { authVersion: Number.MAX_SAFE_INTEGER } });
    await assertError(request(actor, op), 409, "TARGET_INELIGIBLE");
    await User.collection.updateOne({ _id: actor.targetId }, { $unset: { authVersion: "" } });

    const noWrites = {
      findOne: async (filter, options) => {
        const user = await User.collection.findOne(filter, options);
        if (String(filter._id) === actor.actorId) user.role = "user";
        return user;
      },
      updateOne: async () => assert.fail("Stale administrator reached the update"),
    };
    await assert.rejects(mutateAccountStatus({ ...actor, operation: op, collection: noWrites }), { code: "ACTOR_FORBIDDEN" });
    const staleVersion = {
      ...noWrites,
      findOne: async (filter, options) => {
        const user = await User.collection.findOne(filter, options);
        if (String(filter._id) === actor.actorId) user.authVersion = 1;
        return user;
      },
    };
    await assert.rejects(mutateAccountStatus({ ...actor, operation: op, collection: staleVersion }), { code: "ACTOR_UNAUTHENTICATED" });
    const completed = await request(actor, op);
    assert.equal(completed.status, 200);
    const target = await User.collection.findOne({ _id: actor.targetId });
    const template = target.accountStatusOutbox[0];
    const full = Array.from({ length: OUTBOX_CAPACITY }, () => ({ ...template, eventId: randomUUID() }));
    const oldReceipt = target.accountStatusReceipts[0];
    oldReceipt.data.changedAt = new Date(Date.now() - RECEIPT_WINDOW_MS - 1000);
    await User.collection.updateOne({ _id: actor.targetId }, {
      $set: { accountStatusOutbox: full, accountStatusReceipts: [oldReceipt] },
    });
    const reactivate = withProof(actor, operation(actor.targetId, { key: op.key, action: "reactivate", expectedVersion: 1 }));
    await assertError(request(actor, reactivate), 503, "TEMPORARILY_UNAVAILABLE");
    const unchanged = await User.collection.findOne({ _id: actor.targetId });
    assert.equal(unchanged.accountStatusOutbox.length, OUTBOX_CAPACITY);
    assert.equal(unchanged.accountStatus, "suspended");
    await User.collection.updateOne({ _id: actor.targetId }, { $set: { accountStatusOutbox: [template] } });
    assert.equal((await request(actor, reactivate)).status, 200);
    const updated = await User.collection.findOne({ _id: actor.targetId });
    assert.equal(updated.accountStatusOutbox.length, 2);
    assert.equal(updated.accountStatusReceipts.length, 1);
  });

  await t.test("ambiguous outcomes reconcile a durable receipt and never repeat the transition", async () => {
    for (const committed of [true, false]) {
      const actor = await scenario();
      const op = withProof(actor, operation(actor.targetId));
      let writes = 0;
      const collection = {
        findOne: (...args) => User.collection.findOne(...args),
        async updateOne(...args) {
          writes += 1;
          if (writes > 1) {
            assert.deepEqual(Object.keys(args[1].$set), ["accountStatusReceiptFence"]);
            return User.collection.updateOne(...args);
          }
          if (committed) await User.collection.updateOne(...args);
          throw new Error("synthetic lost network response");
        },
      };
      const result = mutateAccountStatus({ ...actor, operation: op, collection });
      if (committed) assert.equal((await result).replayed, true);
      else await assert.rejects(result, { code: "OUTCOME_UNKNOWN" });
      assert.equal(writes, committed ? 2 : 1);
    }
  });

  await t.test("a proof expiring after an uncertain commit preserves the unknown outcome", async (t) => {
    const actor = await scenario();
    const op = withProof(actor, operation(actor.targetId));
    let clock;
    const collection = {
      findOne: (...args) => User.collection.findOne(...args),
      async updateOne(...args) {
        await User.collection.updateOne(...args);
        const expired = Date.now() + 301_000;
        clock = t.mock.method(Date, "now", () => expired);
        throw new Error("synthetic lost write acknowledgment");
      },
    };
    try {
      await assert.rejects(mutateAccountStatus({ ...actor, operation: op, collection }), { code: "OUTCOME_UNKNOWN" });
    } finally {
      clock?.mock.restore();
    }
    const replay = await mutateAccountStatus({ ...actor, operation: withProof(actor, op) });
    assert.equal(replay.replayed, true);
    const stored = await User.collection.findOne({ _id: actor.targetId });
    assert.equal(stored.accountStatusVersion, 1);
    assert.equal(stored.accountStatusOutbox.length, 1);
  });

  await t.test("archive conflict, failed archive write, crash before acknowledgment, and idempotent recovery", async () => {
    const actor = await scenario();
    const op = withProof(actor, operation(actor.targetId));
    const mutation = await request(actor, op);
    assert.equal(mutation.status, 200);
    const eventId = mutation.data.auditEventId;
    const users = {
      aggregate: (pipeline, options) => User.collection.aggregate(
        [{ $match: { _id: actor.targetId } }, ...pipeline], options,
      ),
      updateOne: (...args) => User.collection.updateOne(...args),
    };
    const archive = AccountStatusAudit.collection;
    const sourceFailure = await exportAccountStatusAuditBatch({
      users: { ...users, updateOne: async () => { throw new Error("synthetic unconfirmed source"); } }, archive,
    });
    assert.equal(sourceFailure.sourceFailures, 1);
    assert.equal(await archive.countDocuments({ _id: eventId }), 0);
    const outage = await exportAccountStatusAuditBatch({
      users, archive: { insertOne: async () => { throw new Error("synthetic archive outage"); } },
    });
    assert.equal(outage.archiveFailures, 1);
    assert.equal(outage.delivered, 0);

    const interrupted = await exportAccountStatusAuditBatch({
      users: { ...users, updateOne: async (...args) => {
        if (Array.isArray(args[1])) throw new Error("synthetic crash before acknowledgment");
        return users.updateOne(...args);
      } }, archive,
    });
    assert.equal(interrupted.acknowledgmentFailures, 1);
    assert.equal((await User.collection.findOne({ _id: actor.targetId })).accountStatusOutbox.length, 1);
    const archived = await archive.findOne({ _id: eventId });
    assert.equal(archived.event.reason, REASON);
    await archive.updateOne({ _id: eventId }, { $set: { "event.reason": "simulated conflicting audit record" } });
    const conflict = await exportAccountStatusAuditBatch({ users, archive });
    assert.equal(conflict.archiveConflicts, 1);
    assert.equal((await archive.findOne({ _id: eventId })).event.reason, "simulated conflicting audit record");
    assert.equal((await User.collection.findOne({ _id: actor.targetId })).accountStatusOutbox.length, 1);
    await archive.updateOne({ _id: eventId }, { $set: { event: archived.event } });
    const recovered = await exportAccountStatusAuditBatch({ users, archive });
    assert.equal(recovered.delivered, 1);
    assert.equal(await archive.countDocuments({ _id: eventId }), 1);
    const target = await User.collection.findOne({ _id: actor.targetId });
    assert.deepEqual(target.accountStatusOutbox, []);
    assert.equal(target.accountStatusReceipts.length, 1);
    assert.deepEqual((await archive.findOne({ _id: eventId })).event, archived.event);
    assert.equal((await exportAccountStatusAuditBatch({ users, archive })).delivered, 0);
    assert.equal((await request(actor, op)).data.replayed, true);
    assert.ok(writeConcerns.length >= 10);
    for (const concern of writeConcerns) assert.deepEqual(concern, { w: 1, j: true });
  });
});
