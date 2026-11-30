import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import mongoose from "mongoose";
import User from "../models/User.js";
import {
  ACCOUNT_AUTH_READ_OPTIONS, ACCOUNT_STATE_FIELDS, readAccountState, readAccountStatusVersion,
} from "../utils/accountState.js";
import { ACCOUNT_ACTIONS, AccountStatusError } from "../utils/accountStatusRequest.js";
import { issueAdminReauth, verifyAdminReauth } from "../utils/adminReauth.js";
import {
  confirmReceipt, isAuditEvent, isReceipt, JOURNALED_UPDATE, OUTBOX_CAPACITY, RECEIPT_CAPACITY,
  RECEIPT_WINDOW_MS, snapshotFilter,
} from "./accountStatusStorage.js";

const OUTBOX = "accountStatusOutbox";
const RECEIPTS = "accountStatusReceipts";
const STATE_FIELDS = ACCOUNT_STATE_FIELDS.split(" ");
const SNAPSHOT_FIELDS = [...STATE_FIELDS, OUTBOX, RECEIPTS];
const READ_OPTIONS = { ...ACCOUNT_AUTH_READ_OPTIONS, timeoutMS: 5000 };
const STATE_PROJECTION = Object.fromEntries(STATE_FIELDS.map((field) => [field, 1]));

async function lookup(collection, id, projection) {
  try {
    return await collection.findOne({ _id: new mongoose.Types.ObjectId(id) }, {
      ...READ_OPTIONS, projection: { role: 1, ...STATE_PROJECTION, ...projection },
    });
  } catch {
    throw new AccountStatusError("TEMPORARILY_UNAVAILABLE");
  }
}

async function requireCurrentActor(collection, actorId, session, withPassword = false) {
  const actor = await lookup(collection, actorId, withPassword ? { password: 1 } : {});
  const state = actor && readAccountState(actor);
  if (state?.accountStatus !== "active" || state.authVersion !== session.authVersion ||
      session.expiresAt <= Math.floor(Date.now() / 1000)) {
    throw new AccountStatusError("ACTOR_UNAUTHENTICATED");
  }
  if (actor.role !== "admin") throw new AccountStatusError("ACTOR_FORBIDDEN");
  return actor;
}

function readBoundedArray(target, field, capacity, validate, identity) {
  if (!Object.hasOwn(target, field)) return [];
  const entries = target[field];
  if (!Array.isArray(entries) || entries.length > capacity ||
      !entries.every((entry) => validate(entry, String(target._id))) ||
      new Set(entries.map(identity)).size !== entries.length) {
    throw new AccountStatusError("TEMPORARILY_UNAVAILABLE");
  }
  return entries;
}

function activeReceipts(target, now) {
  const receipts = readBoundedArray(target, RECEIPTS, RECEIPT_CAPACITY, isReceipt,
    ({ actorId, key }) => `${actorId}/${key}`);
  return receipts.filter(({ data }) => data.changedAt.getTime() > now - RECEIPT_WINDOW_MS);
}

function findReceipt(receipts, actorId, operation) {
  return receipts.find(({ actorId: owner, key }) => owner === actorId && key === operation.key);
}

function responseData(receipt, replayed) {
  const { data } = receipt;
  return {
    ...data,
    accountStatusVersion: readAccountStatusVersion(data),
    changedAt: data.changedAt.toISOString(),
    replayed,
  };
}

async function replayReceipt(collection, target, receipt, actorId, session, operation) {
  if (receipt.action !== operation.action ||
      receipt.reasonDigest !== operation.reasonDigest ||
      readAccountStatusVersion(receipt.data) - 1 !== operation.expectedVersion) {
    throw new AccountStatusError("IDEMPOTENCY_CONFLICT");
  }

  await requireCurrentActor(collection, actorId, session);
  verifyAdminReauth(actorId, session, operation);
  try {
    // A real journaled write fences a receipt seen after a lost write acknowledgment.
    if (await confirmReceipt(collection, target, receipt)) return responseData(receipt, true);
  } catch {
    throw new AccountStatusError("OUTCOME_UNKNOWN");
  }
  throw new AccountStatusError("OUTCOME_UNKNOWN");
}

function requireEligibleTarget(target) {
  if (!target) throw new AccountStatusError("USER_NOT_FOUND");
  if (target.role !== "user") throw new AccountStatusError("TARGET_INELIGIBLE");
  const state = readAccountState(target);
  if (!state) throw new AccountStatusError("TARGET_INELIGIBLE");
  return state;
}

export async function stepUpAccountStatus({
  actorId, session, operation, password, collection = User.collection,
}) {
  if (actorId === operation.targetId) throw new AccountStatusError("TARGET_INELIGIBLE");
  const actor = await requireCurrentActor(collection, actorId, session, true);
  if (typeof actor.password !== "string" || !(await bcrypt.compare(password, actor.password))) {
    throw new AccountStatusError("REAUTH_FAILED");
  }
  return issueAdminReauth(actorId, session, operation);
}

export async function mutateAccountStatus({
  actorId, session, operation, requestId = randomUUID(), collection = User.collection,
}) {
  verifyAdminReauth(actorId, session, operation);
  if (actorId === operation.targetId) throw new AccountStatusError("TARGET_INELIGIBLE");
  const target = await lookup(collection, operation.targetId, { [OUTBOX]: 1, [RECEIPTS]: 1 });
  const state = requireEligibleTarget(target);
  const receipts = activeReceipts(target, Date.now());
  const existing = findReceipt(receipts, actorId, operation);
  if (existing) return replayReceipt(collection, target, existing, actorId, session, operation);

  const statusVersion = readAccountStatusVersion(target);
  const { from, to } = ACCOUNT_ACTIONS[operation.action];
  if (statusVersion !== operation.expectedVersion || state.accountStatus !== from) {
    throw new AccountStatusError("STATUS_CONFLICT");
  }
  if (state.authVersion >= Number.MAX_SAFE_INTEGER || statusVersion >= Number.MAX_SAFE_INTEGER) {
    throw new AccountStatusError("TARGET_INELIGIBLE");
  }
  const outbox = readBoundedArray(target, OUTBOX, OUTBOX_CAPACITY, isAuditEvent, ({ eventId }) => eventId);
  if (outbox.length >= OUTBOX_CAPACITY || receipts.length >= RECEIPT_CAPACITY) {
    throw new AccountStatusError("TEMPORARILY_UNAVAILABLE");
  }

  const changedAt = new Date();
  const eventId = randomUUID();
  const event = {
    eventId, actorId, targetId: operation.targetId, action: operation.action, timestamp: changedAt,
    reason: operation.reason, previousStatus: from, accountStatus: to, requestId, outcome: "success",
  };
  const receipt = {
    actorId, key: operation.key, action: operation.action, reasonDigest: operation.reasonDigest,
    data: {
      userId: operation.targetId, previousStatus: from, accountStatus: to,
      accountStatusVersion: statusVersion + 1, changedAt, requestId, auditEventId: eventId,
    },
  };
  const update = {
    accountStatus: to,
    authVersion: state.authVersion + 1,
    accountStatusVersion: statusVersion + 1,
    accountStatusChangedAt: changedAt,
    [OUTBOX]: [...outbox, event],
    [RECEIPTS]: [...receipts, receipt],
  };
  if (!readAccountState(update)) throw new AccountStatusError("INTERNAL_ERROR");

  const filter = {
    _id: target._id,
    role: "user",
    $expr: snapshotFilter(target, [...SNAPSHOT_FIELDS, "role"], update),
  };
  await requireCurrentActor(collection, actorId, session);
  verifyAdminReauth(actorId, session, operation);
  let uncertain = false;
  try {
    const result = await collection.updateOne(filter, { $set: update }, JOURNALED_UPDATE);
    if (result.acknowledged && result.modifiedCount === 1) return responseData(receipt, false);
    uncertain = !result.acknowledged;
  } catch {
    uncertain = true;
  }

  let current;
  let committed;
  try {
    current = await lookup(collection, operation.targetId, { [RECEIPTS]: 1 });
    if (current) committed = findReceipt(activeReceipts(current, Date.now()), actorId, operation);
  } catch (error) {
    if (uncertain) throw new AccountStatusError("OUTCOME_UNKNOWN");
    throw error;
  }
  if (committed) {
    try {
      return await replayReceipt(collection, current, committed, actorId, session, operation);
    } catch (error) {
      if (uncertain && ["TEMPORARILY_UNAVAILABLE", "REAUTH_REQUIRED"].includes(error.code)) {
        throw new AccountStatusError("OUTCOME_UNKNOWN");
      }
      throw error;
    }
  }
  if (uncertain) throw new AccountStatusError("OUTCOME_UNKNOWN");
  const currentState = requireEligibleTarget(current);
  if (currentState.accountStatus !== from || readAccountStatusVersion(current) !== operation.expectedVersion) {
    throw new AccountStatusError("STATUS_CONFLICT");
  }
  throw new AccountStatusError("TEMPORARILY_UNAVAILABLE");
}
