import { AuthenticatedRequestError, authenticatedRequest } from "./authenticatedRequest.js";

const USERS_URL = "http://localhost:5000/api/admin/users";
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const PROOF = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const COMMON = ["capability", "signal", "idempotencyKey", "reason", "expectedVersion"];
const ACTIONS = { suspend: ["active", "suspended"], reactivate: ["suspended", "active"] };

export function normalizeAccountReason(reason) {
  if (typeof reason !== "string" || /[\p{Cc}\p{Cs}]/u.test(reason)) return null;
  const trimmed = reason.trim();
  return trimmed && Array.from(trimmed).length <= 500 ? trimmed : null;
}

function exact(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function timestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function matches(value, pattern) {
  return typeof value === "string" && pattern.test(value);
}

async function submit(userId, options, mutation) {
  const stepUp = mutation === undefined;
  const fields = [...COMMON, ...(stepUp ? ["action", "password"] : ["proof"])];
  if (!matches(userId, OBJECT_ID) || !options || typeof options !== "object" || Array.isArray(options) ||
      Reflect.ownKeys(options).some((key) => !fields.includes(key))) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }
  const { capability, signal, expectedVersion, idempotencyKey, password, proof } = options;
  const action = stepUp ? options.action : mutation;
  const reason = normalizeAccountReason(options.reason);
  if (!reason || !matches(idempotencyKey, UUID) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
      typeof action !== "string" || !Object.hasOwn(ACTIONS, action) ||
      (stepUp ? typeof password !== "string" || !password : !matches(proof, PROOF) || proof.length > 2048)) {
    throw new AuthenticatedRequestError("invalid-request-options");
  }
  const target = userId.toLowerCase();
  const path = stepUp ? "account-status/step-up" : action;
  const { data, status } = await authenticatedRequest(capability, `${USERS_URL}/${target}/${path}`, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
      ...(stepUp ? {} : { "X-Admin-Reauth": proof }),
    },
    body: JSON.stringify(stepUp ? { password, action, reason, expectedVersion } : { reason, expectedVersion, confirm: true }),
  });
  const result = data?.data;
  const [from, to] = ACTIONS[action];
  const valid = stepUp
    ? exact(result, ["proof", "expiresAt"]) && matches(result.proof, PROOF) && result.proof.length <= 2048 && timestamp(result.expiresAt)
    : exact(result, ["userId", "previousStatus", "accountStatus", "accountStatusVersion",
      "changedAt", "requestId", "auditEventId", "replayed"]) &&
      result.userId === target && result.previousStatus === from && result.accountStatus === to &&
      Number.isSafeInteger(result.accountStatusVersion) && result.accountStatusVersion === expectedVersion + 1 &&
      timestamp(result.changedAt) && matches(result.requestId, UUID) && matches(result.auditEventId, UUID) &&
      typeof result.replayed === "boolean";
  if (status !== 200 || !exact(data, ["success", "data"]) || data.success !== true || !valid) {
    throw new AuthenticatedRequestError("malformed-response", status);
  }
  return result;
}

export const stepUpAdminAccount = (userId, options) => submit(userId, options);
export const suspendAdminUser = (userId, options) => submit(userId, options, "suspend");
export const reactivateAdminUser = (userId, options) => submit(userId, options, "reactivate");
