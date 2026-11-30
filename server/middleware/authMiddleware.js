import mongoose from "mongoose";
import User from "../models/User.js";
import {
  ACCOUNT_AUTH_READ_OPTIONS,
  ACCOUNT_STATE_FIELDS,
  readAccountState,
} from "../utils/accountState.js";
import { isSupportedRole, verifyAuthToken } from "../utils/authToken.js";

const DATABASE_CONNECTIVITY_ERROR_NAMES = new Set([
  "MongooseServerSelectionError",
  "MongoServerSelectionError",
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoOperationTimeoutError",
  "MongoNotConnectedError",
  "MongoTopologyClosedError",
  "MongoPoolClearedError",
  "MongoWaitQueueTimeoutError",
]);
const DATABASE_CONNECTIVITY_ERROR_CODES = new Set([
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
]);

function sendInvalidToken(res) {
  return res.status(401).json({
    success: false,
    message: "Invalid authentication token.",
  });
}

function isDatabaseConnectivityError(error) {
  const seen = new Set();
  let current = error;

  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if (
      DATABASE_CONNECTIVITY_ERROR_NAMES.has(current.name) ||
      DATABASE_CONNECTIVITY_ERROR_CODES.has(current.code) ||
      (current.name === "MongooseError" &&
        typeof current.message === "string" &&
        /buffering timed out/i.test(current.message))
    ) {
      return true;
    }
    current = current.cause;
  }

  return false;
}

export class AuthorizationError extends Error {
  constructor(kind) {
    super("Authorization could not be confirmed.");
    this.kind = kind;
  }
}

export function sendAuthorizationError(res, error) {
  if (!(error instanceof AuthorizationError)) return false;
  if (error.kind === "invalid") return sendInvalidToken(res);
  if (error.kind === "expired") {
    return res.status(401).json({
      success: false, message: "Authentication token has expired. Please log in again.",
    });
  }
  if (error.kind === "role") {
    return res.status(403).json({
      success: false, message: "Access denied. Administrator privileges are required.",
    });
  }
  const unavailable = error.kind === "database_unavailable";
  return res.status(unavailable ? 503 : 500).json({
    success: false,
    message: unavailable
      ? "Authentication service is temporarily unavailable. Please try again."
      : "Internal server error while authenticating.",
  });
}

async function verifyCurrentAccount({ userId, authVersion, expiresAt }, { role, timeoutMS } = {}) {
  if (expiresAt <= Math.floor(Date.now() / 1000)) throw new AuthorizationError("expired");
  let user;
  try {
    const options = timeoutMS === undefined ? ACCOUNT_AUTH_READ_OPTIONS : { ...ACCOUNT_AUTH_READ_OPTIONS, timeoutMS };
    user = await User.findById(userId, null, options).select(`_id role ${ACCOUNT_STATE_FIELDS}`).lean();
  } catch (error) {
    const category = isDatabaseConnectivityError(error) ? "database_unavailable" : "database_error";
    console.error("Authentication user lookup failed.", { category });
    throw new AuthorizationError(category);
  }
  const state = user && readAccountState(user);
  if (!(user?._id instanceof mongoose.Types.ObjectId) ||
      user._id.toString() !== userId.toLowerCase() ||
      !isSupportedRole(user.role) ||
      state?.accountStatus !== "active" || state.authVersion !== authVersion) {
    throw new AuthorizationError("invalid");
  }
  if (expiresAt <= Math.floor(Date.now() / 1000)) throw new AuthorizationError("expired");
  if (role !== undefined && user.role !== role) throw new AuthorizationError("role");
  return user;
}

export async function recheckAuthorization(req, { role } = {}) {
  const session = req.authSession;
  if (!session || session.userId !== String(req.user?.userId)) throw new AuthorizationError("invalid");
  await verifyCurrentAccount(session, { role, timeoutMS: 5000 });
}

const authMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      message: "Access denied. Authentication token is required.",
    });
  }

  const token = authHeader.slice("Bearer ".length);
  if (!token || token.trim() !== token || /\s/.test(token)) {
    return sendInvalidToken(res);
  }

  let decoded;
  try {
    decoded = verifyAuthToken(token);
  } catch (error) {
    if (error?.name === "TokenExpiredError") {
      return sendAuthorizationError(res, new AuthorizationError("expired"));
    }
    return sendInvalidToken(res);
  }

  let user;
  try {
    user = await verifyCurrentAccount({ userId: decoded.userId, authVersion: decoded.authVersion, expiresAt: decoded.exp });
  } catch (error) {
    return sendAuthorizationError(res, error) || next(error);
  }

  req.user = {
    userId: user._id.toString(),
    role: user.role,
  };
  req.authSession = Object.freeze({
    userId: req.user.userId, jti: decoded.jti, authVersion: decoded.authVersion, expiresAt: decoded.exp,
  });

  return next();
};

export default authMiddleware;
