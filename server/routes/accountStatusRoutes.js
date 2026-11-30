import { randomUUID } from "node:crypto";
import express from "express";
import { accountManagementEnabled } from "../config/accountStatusRelease.js";
import { createAccountStatusRateLimit } from "../middleware/accountStatusRateLimit.js";
import { mutateAccountStatus, stepUpAccountStatus } from "../services/accountStatusService.js";
import { AccountStatusError, parseAccountStatusRequest } from "../utils/accountStatusRequest.js";

const ENDPOINT = /^\/users\/[^/]+\/(account-status\/step-up|suspend|reactivate)\/?$/i;
const parseJson = express.json({ limit: "8kb", inflate: false });
const stepUpLimit = createAccountStatusRateLimit(5);
const mutationLimit = createAccountStatusRateLimit(15);

const ERRORS = Object.freeze({
  INVALID_REQUEST: [400, "Invalid account status request."],
  USER_NOT_FOUND: [404, "User not found."],
  TARGET_INELIGIBLE: [409, "This account cannot be managed through this endpoint."],
  STATUS_CONFLICT: [409, "The account status or version has changed."],
  IDEMPOTENCY_CONFLICT: [409, "This idempotency key was used with a different request."],
  REAUTH_FAILED: [422, "Administrator reauthentication failed."],
  REAUTH_REQUIRED: [428, "Administrator reauthentication is required for this request."],
  RATE_LIMITED: [429, "Too many account status requests."],
  TEMPORARILY_UNAVAILABLE: [503, "Account status management is temporarily unavailable."],
  OUTCOME_UNKNOWN: [503, "The outcome could not be confirmed. Use the original idempotency key and payload."],
  INTERNAL_ERROR: [500, "Internal server error while managing account status."],
});

function logSecurityFailure(res, status, category) {
  console.warn("Administrator account status request ended without confirmed success.", {
    requestId: res.locals.accountStatusRequestId,
    operation: res.locals.accountStatusOperation,
    status,
    category,
  });
}

function sendError(res, code) {
  res.locals.accountStatusFailureLogged = true;
  if (code === "ACTOR_UNAUTHENTICATED") {
    logSecurityFailure(res, 401, code);
    return res.status(401).json({ success: false, message: "Invalid authentication token." });
  }
  if (code === "ACTOR_FORBIDDEN") {
    logSecurityFailure(res, 403, code);
    return res.status(403).json({ success: false, message: "Access denied. Administrator privileges are required." });
  }
  const [status, message] = ERRORS[code];
  logSecurityFailure(res, status, code);
  return res.status(status).json({ success: false, code, message });
}

export function accountStatusResponsePolicy(req, res, next) {
  const match = req.method === "POST" && ENDPOINT.exec(req.path);
  if (!match) return next();
  res.locals.accountStatusRequestId = randomUUID();
  res.locals.accountStatusOperation = match[1].toLowerCase();
  res.set("Cache-Control", "no-store");
  res.once("finish", () => {
    if (res.statusCode >= 400 && !res.locals.accountStatusFailureLogged) {
      logSecurityFailure(res, res.statusCode, "AUTHORIZATION_OR_REQUEST_REJECTED");
    }
  });
  return next();
}

export function accountStatusRequestError(error, _req, res, next) {
  if (!res.locals.accountStatusRequestId) return next(error);
  const invalidInput = error.status >= 400 && error.status < 500;
  return sendError(res, invalidInput ? "INVALID_REQUEST" : "INTERNAL_ERROR");
}

function gate(limit) {
  return (req, res, next) => {
    if (!accountManagementEnabled()) return sendError(res, "TEMPORARILY_UNAVAILABLE");
    if (!limit(req.user.userId)) return sendError(res, "RATE_LIMITED");
    return next();
  };
}

function handler(action) {
  return async (req, res) => {
    try {
      const operation = parseAccountStatusRequest(req, action);
      const input = { actorId: req.user.userId, session: req.authSession, operation };
      const data = action === undefined
        ? await stepUpAccountStatus({ ...input, password: req.body.password })
        : await mutateAccountStatus({ ...input, requestId: res.locals.accountStatusRequestId });
      return res.json({ success: true, data });
    } catch (error) {
      const code = error instanceof AccountStatusError ? error.code : "INTERNAL_ERROR";
      return sendError(res, code);
    }
  };
}

export function registerAccountStatusRoutes(router) {
  router.post("/users/:userId/account-status/step-up", gate(stepUpLimit), parseJson, handler());
  router.post("/users/:userId/suspend", gate(mutationLimit), parseJson, handler("suspend"));
  router.post("/users/:userId/reactivate", gate(mutationLimit), parseJson, handler("reactivate"));
  router.use(accountStatusRequestError);
}
