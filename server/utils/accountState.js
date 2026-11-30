import mongoose from "mongoose";

export const INITIAL_ACCOUNT_STATE = Object.freeze({
  accountStatus: "active",
  authVersion: 0,
  accountStatusVersion: 0,
  accountStatusChangedAt: null,
});

export const ACCOUNT_STATE_FIELDS = Object.keys(INITIAL_ACCOUNT_STATE).join(" ");
export const ACCOUNT_AUTH_READ_OPTIONS = Object.freeze({
  promoteValues: false,
  readPreference: "primary",
});

export function isAccountVersion(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function readField(user, key) {
  return Object.hasOwn(user, key) ? user[key] : INITIAL_ACCOUNT_STATE[key];
}

function readVersion(user, key) {
  return readBsonNumber(readField(user, key));
}

export function readBsonNumber(value) {
  const { Int32, Double, Long } = mongoose.mongo.BSON;
  // A Long outside the safe range still fails after conversion.
  if (value instanceof Long) return value.toNumber();
  if (value instanceof Int32 || value instanceof Double) return value.valueOf();
  return value;
}

export function readAccountState(user) {
  const accountStatus = readField(user, "accountStatus");
  const authVersion = readVersion(user, "authVersion");
  const statusVersion = readVersion(user, "accountStatusVersion");
  const changedAt = readField(user, "accountStatusChangedAt");

  if (
    (accountStatus !== "active" && accountStatus !== "suspended") ||
    !isAccountVersion(authVersion) ||
    !isAccountVersion(statusVersion) ||
    statusVersion > authVersion ||
    (statusVersion === 0 && (accountStatus !== "active" || changedAt !== null)) ||
    (statusVersion > 0 && (!Object.hasOwn(user, "accountStatus") ||
      !(changedAt instanceof Date) || !Number.isFinite(changedAt.getTime())))
  ) {
    return null;
  }

  return { accountStatus, authVersion };
}

export function readAccountStatusVersion(user) {
  return readVersion(user, "accountStatusVersion");
}
