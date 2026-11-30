import { createHash } from "node:crypto";
import { isAccountVersion } from "./accountState.js";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const OBJECT_ID = /^[\da-f]{24}$/i;

export const ACCOUNT_ACTIONS = Object.freeze({
  suspend: { from: "active", to: "suspended" },
  reactivate: { from: "suspended", to: "active" },
});

export class AccountStatusError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function hasExactFields(value, fields) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

export function digestReason(reason) {
  return createHash("sha256").update(reason).digest("hex");
}

function singleHeader(req, name) {
  const count = req.rawHeaders.filter((entry, index) => index % 2 === 0 && entry.toLowerCase() === name).length;
  return count === 1 ? req.headers[name] : undefined;
}

export function parseAccountStatusRequest(req, action) {
  const stepUp = action === undefined;
  const body = req.body;
  const target = req.params.userId;
  const key = singleHeader(req, "idempotency-key");
  if (req.originalUrl.includes("?") || !req.is("application/json") ||
      !OBJECT_ID.test(target ?? "") || !UUID.test(key ?? "") ||
      !hasExactFields(body, stepUp
        ? ["password", "action", "reason", "expectedVersion"]
        : ["reason", "expectedVersion", "confirm"]) ||
      !isAccountVersion(body.expectedVersion) ||
      typeof body.reason !== "string" || /[\p{Cc}\p{Cs}]/u.test(body.reason)) {
    throw new AccountStatusError("INVALID_REQUEST");
  }
  const reason = body.reason.trim();
  if (!reason || Array.from(reason).length > 500) throw new AccountStatusError("INVALID_REQUEST");
  if (stepUp) {
    if (typeof body.action !== "string" || !Object.hasOwn(ACCOUNT_ACTIONS, body.action) ||
        typeof body.password !== "string" || !body.password) {
      throw new AccountStatusError("INVALID_REQUEST");
    }
  } else if (body.confirm !== true) {
    throw new AccountStatusError("INVALID_REQUEST");
  }
  return {
    targetId: target.toLowerCase(),
    key: key.toLowerCase(),
    action: stepUp ? body.action : action,
    expectedVersion: body.expectedVersion,
    reason,
    reasonDigest: digestReason(reason),
    proof: stepUp ? undefined : singleHeader(req, "x-admin-reauth"),
  };
}
