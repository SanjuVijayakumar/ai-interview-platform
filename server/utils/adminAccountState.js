import { ACCOUNT_STATE_FIELDS, readAccountState, readAccountStatusVersion } from "./accountState.js";

export const ACCOUNT_STATE_PROJECTION = Object.fromEntries(ACCOUNT_STATE_FIELDS.split(" ").map((key) => [key, 1]));

export function serializeAccountState(user) {
  const state = readAccountState(user);
  return {
    accountStatus: state?.accountStatus ?? "unknown",
    accountStatusVersion: state ? readAccountStatusVersion(user) : null,
    accountStatusChangedAt: state ? user.accountStatusChangedAt?.toISOString() ?? null : null,
  };
}

// Mirror the raw BSON account validator in Mongo so filtering precedes count and pagination.
export function accountStatusFilter(status) {
  const typeIs = (field, type) => ({ $eq: [{ $type: field }, type] });
  const defaultMissing = (field, value) => ({ $cond: [typeIs(field, "missing"), value, field] });
  const safeInteger = (field) => ({ $cond: [
    { $in: [{ $type: field }, ["int", "long", "double"]] },
    { $and: [{ $gte: [field, 0] }, { $lte: [field, Number.MAX_SAFE_INTEGER] }, { $eq: [field, { $trunc: field }] }] },
    false,
  ] });
  const changedAt = "$accountStatusChangedAt";
  return { $let: {
    vars: {
      auth: defaultMissing("$authVersion", 0),
      version: defaultMissing("$accountStatusVersion", 0),
    },
    in: { $and: [
      { $or: [
        { $and: [typeIs("$accountStatus", "string"), { $eq: ["$accountStatus", status] }] },
        ...(status === "active" ? [typeIs("$accountStatus", "missing")] : []),
      ] },
      safeInteger("$$auth"), safeInteger("$$version"), { $lte: ["$$version", "$$auth"] },
      { $cond: [
        { $eq: ["$$version", 0] },
        status === "active" ? { $in: [{ $type: changedAt }, ["missing", "null"]] } : false,
        { $cond: [
          { $and: [typeIs("$accountStatus", "string"), typeIs(changedAt, "date")] },
          { $lte: [{ $abs: { $toDouble: { $toLong: changedAt } } }, 8_640_000_000_000_000] },
          false,
        ] },
      ] },
    ] },
  } };
}
