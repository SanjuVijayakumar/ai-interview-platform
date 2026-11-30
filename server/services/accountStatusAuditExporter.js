import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import User from "../models/User.js";
import AccountStatusAudit from "../models/AccountStatusAudit.js";
import { isAuditEvent, JOURNALED_UPDATE, JOURNALED_WRITE, snapshotFilter } from "./accountStatusStorage.js";

const USERS_PER_BATCH = 50;
const EVENTS_PER_USER = 4;
const OUTBOX = "accountStatusOutbox";

async function archiveEvent(archive, event) {
  const deliveryFence = randomUUID();
  try {
    const result = await archive.insertOne({ _id: event.eventId, event, deliveryFence }, JOURNALED_WRITE);
    return result.acknowledged;
  } catch (error) {
    if (error?.code !== 11000) throw error;
    // A journaled metadata write confirms an identical event seen after a prior ambiguous write.
    const result = await archive.updateOne({
      _id: event.eventId,
      $expr: { $and: [
        { $eq: ["$event", { $literal: event }] },
        ...Object.entries(event).map(([field, value]) => ({
          $eq: [{ $type: `$event.${field}` }, { $type: { $literal: value } }],
        })),
      ] },
    }, { $set: { deliveryFence } }, JOURNALED_UPDATE);
    if (result.acknowledged && result.matchedCount === 0) throw error;
    return result.acknowledged && result.modifiedCount === 1;
  }
}

async function confirmSourceEvent(users, userId, event) {
  const update = { accountStatusOutboxFence: randomUUID() };
  const result = await users.updateOne({
    _id: userId,
    $expr: { $and: [
      { $in: [{ $literal: event }, { $cond: [{ $isArray: `$${OUTBOX}` }, `$${OUTBOX}`, []] }] },
      snapshotFilter({}, [], update),
    ] },
  }, { $set: update }, JOURNALED_UPDATE);
  return result.acknowledged && result.modifiedCount === 1;
}

async function acknowledgeEvent(users, userId, event) {
  const exactEvent = { $eq: ["$$event", { $literal: event }] };
  const result = await users.updateOne({
    _id: userId,
    $expr: { $isArray: `$${OUTBOX}` },
  }, [{
    $set: {
      [OUTBOX]: { $filter: { input: `$${OUTBOX}`, as: "event", cond: { $not: [exactEvent] } } },
    },
  }], JOURNALED_UPDATE);
  return result.acknowledged && result.matchedCount === 1;
}

export async function exportAccountStatusAuditBatch({
  afterId, users = User.collection, archive = AccountStatusAudit.collection,
} = {}) {
  if (afterId !== undefined && (typeof afterId !== "string" || !mongoose.isObjectIdOrHexString(afterId))) {
    throw new TypeError("Invalid audit export cursor.");
  }
  const diagnostics = {
    scannedUsers: 0,
    observedPending: 0,
    delivered: 0,
    invalidEvents: 0,
    sourceFailures: 0,
    archiveConflicts: 0,
    archiveFailures: 0,
    acknowledgmentFailures: 0,
    scanFailed: false,
    nextAfterId: null,
  };
  let batch;
  try {
    const path = `$${OUTBOX}`;
    batch = await users.aggregate([
      { $match: { _id: { $type: "objectId", ...(afterId === undefined ? {} : { $gt: new mongoose.Types.ObjectId(afterId) }) } } },
      { $sort: { _id: 1 } },
      { $limit: USERS_PER_BATCH },
      { $project: { [OUTBOX]: {
        $switch: {
          branches: [
            { case: { $isArray: path }, then: { $slice: [path, EVENTS_PER_USER] } },
            { case: { $eq: [{ $type: path }, "missing"] }, then: "$$REMOVE" },
          ],
          default: null,
        },
      } } },
    ], {
      readPreference: "primary",
      promoteValues: false,
      timeoutMS: 5000,
    }).toArray();
  } catch {
    diagnostics.scanFailed = true;
    return diagnostics;
  }
  diagnostics.scannedUsers = batch.length;
  if (batch.length === USERS_PER_BATCH) diagnostics.nextAfterId = String(batch.at(-1)._id);

  for (const user of batch) {
    if (!Object.hasOwn(user, OUTBOX)) continue;
    if (!Array.isArray(user[OUTBOX])) {
      diagnostics.invalidEvents += 1;
      continue;
    }
    for (const event of user[OUTBOX]) {
      diagnostics.observedPending += 1;
      if (!isAuditEvent(event, String(user._id))) {
        diagnostics.invalidEvents += 1;
        continue;
      }
      try {
        if (!await confirmSourceEvent(users, user._id, event)) {
          diagnostics.sourceFailures += 1;
          continue;
        }
      } catch {
        diagnostics.sourceFailures += 1;
        continue;
      }
      try {
        if (!await archiveEvent(archive, event)) {
          diagnostics.archiveFailures += 1;
          continue;
        }
      } catch (error) {
        if (error?.code === 11000) diagnostics.archiveConflicts += 1;
        else diagnostics.archiveFailures += 1;
        continue;
      }
      try {
        if (await acknowledgeEvent(users, user._id, event)) diagnostics.delivered += 1;
        else diagnostics.acknowledgmentFailures += 1;
      } catch {
        diagnostics.acknowledgmentFailures += 1;
      }
    }
  }
  return diagnostics;
}
