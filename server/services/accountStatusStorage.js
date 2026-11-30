import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { ACCOUNT_ACTIONS, hasExactFields } from "../utils/accountStatusRequest.js";
import { isAccountVersion, readAccountStatusVersion } from "../utils/accountState.js";

export const OUTBOX_CAPACITY = 32;
export const RECEIPT_CAPACITY = 64;
export const RECEIPT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const JOURNALED_WRITE = Object.freeze({
  writeConcern: { w: 1, journal: true },
  timeoutMS: 5000,
});
export const JOURNALED_UPDATE = Object.freeze({
  ...JOURNALED_WRITE,
  collation: { locale: "simple" },
});

const OBJECT_ID = /^[\da-f]{24}$/;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const HEX_DIGEST = /^[\da-f]{64}$/;
const MAX_BSON_SIZE = 16 * 1024 * 1024;
const METADATA_HEADROOM = 4096;

const isId = (value, pattern) => typeof value === "string" && pattern.test(value);
const isDate = (value) => value instanceof Date && Number.isFinite(value.getTime());

export function isAuditEvent(event, targetId) {
  if (!hasExactFields(event, [
    "eventId", "actorId", "targetId", "action", "timestamp", "reason",
    "previousStatus", "accountStatus", "requestId", "outcome",
  ]) || typeof event.action !== "string" || !Object.hasOwn(ACCOUNT_ACTIONS, event.action)) return false;
  const { from, to } = ACCOUNT_ACTIONS[event.action];
  return isId(event.eventId, UUID) && isId(event.requestId, UUID) && isId(event.actorId, OBJECT_ID) &&
    event.targetId === targetId && event.previousStatus === from && event.accountStatus === to &&
    event.outcome === "success" && isDate(event.timestamp) &&
    typeof event.reason === "string" && event.reason === event.reason.trim() &&
    event.reason.length > 0 && Array.from(event.reason).length <= 500 && !/[\p{Cc}\p{Cs}]/u.test(event.reason);
}

export function isReceipt(receipt, targetId) {
  if (!hasExactFields(receipt, ["actorId", "key", "action", "reasonDigest", "data"]) ||
      typeof receipt.action !== "string" || !Object.hasOwn(ACCOUNT_ACTIONS, receipt.action) ||
      !hasExactFields(receipt.data, [
        "userId", "previousStatus", "accountStatus", "accountStatusVersion", "changedAt", "requestId", "auditEventId",
      ])) return false;
  const { data } = receipt;
  const { from, to } = ACCOUNT_ACTIONS[receipt.action];
  const version = readAccountStatusVersion(data);
  return isId(receipt.actorId, OBJECT_ID) && isId(receipt.key, UUID) && isId(receipt.reasonDigest, HEX_DIGEST) &&
    data.userId === targetId && data.previousStatus === from && data.accountStatus === to &&
    isAccountVersion(version) && version > 0 &&
    isDate(data.changedAt) && isId(data.requestId, UUID) && isId(data.auditEventId, UUID);
}

function exactField(value, field) {
  if (!Object.hasOwn(value, field)) return { $eq: [{ $type: `$${field}` }, "missing"] };
  const expected = value[field];
  const literal = { $literal: expected };
  return {
    $and: [
      { $eq: [{ $type: `$${field}` }, { $type: literal }] },
      { $eq: [`$${field}`, literal] },
    ],
  };
}

export function snapshotFilter(snapshot, fields, update) {
  const addedBytes = mongoose.mongo.BSON.calculateObjectSize(update) + METADATA_HEADROOM;
  return { $and: [
    ...fields.map((field) => exactField(snapshot, field)),
    { $lte: [{ $bsonSize: "$$ROOT" }, MAX_BSON_SIZE - addedBytes] },
  ] };
}

export async function confirmReceipt(collection, target, receipt) {
  const fence = { accountStatusReceiptFence: randomUUID() };
  const result = await collection.updateOne({
    _id: target._id,
    role: "user",
    $expr: {
      $and: [
        { $in: [{ $literal: receipt }, {
          $cond: [{ $isArray: "$accountStatusReceipts" }, "$accountStatusReceipts", []],
        }] },
        { $gt: [{ $literal: receipt.data.changedAt }, { $subtract: ["$$NOW", RECEIPT_WINDOW_MS] }] },
        snapshotFilter({ role: "user" }, ["role"], fence),
      ],
    },
  }, { $set: fence }, JOURNALED_UPDATE);
  return result.acknowledged && result.modifiedCount === 1;
}
