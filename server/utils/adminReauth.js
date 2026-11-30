import { createHmac } from "node:crypto";
import jwt from "jsonwebtoken";
import { TOKEN_ALGORITHM, TOKEN_ISSUER } from "./authToken.js";
import { AccountStatusError } from "./accountStatusRequest.js";

const AUDIENCE = "prepx-admin-account-status";
const LIFETIME_SECONDS = 300;

function signingKey() {
  if (!process.env.JWT_SECRET) throw new Error("JWT signing key is unavailable");
  return createHmac("sha256", process.env.JWT_SECRET).update(AUDIENCE).digest();
}

function binding(actorId, session, operation) {
  return {
    actorId,
    bearerJti: session.jti,
    authVersion: session.authVersion,
    targetId: operation.targetId,
    action: operation.action,
    key: operation.key,
    expectedVersion: operation.expectedVersion,
    reasonDigest: operation.reasonDigest,
  };
}

export function issueAdminReauth(actorId, session, operation) {
  const iat = Math.floor(Date.now() / 1000);
  const proof = jwt.sign({ ...binding(actorId, session, operation), iat }, signingKey(), {
    algorithm: TOKEN_ALGORITHM,
    issuer: TOKEN_ISSUER,
    audience: AUDIENCE,
    expiresIn: LIFETIME_SECONDS,
  });
  return { proof, expiresAt: new Date((iat + LIFETIME_SECONDS) * 1000).toISOString() };
}

export function verifyAdminReauth(actorId, session, operation) {
  if (typeof operation.proof !== "string" || operation.proof.length > 2048) {
    throw new AccountStatusError("REAUTH_REQUIRED");
  }
  const key = signingKey();
  const now = Math.floor(Date.now() / 1000);
  let claims;
  try {
    claims = jwt.verify(operation.proof, key, {
      algorithms: [TOKEN_ALGORITHM], issuer: TOKEN_ISSUER, audience: AUDIENCE, clockTimestamp: now,
    });
  } catch {
    throw new AccountStatusError("REAUTH_REQUIRED");
  }
  if (!Number.isSafeInteger(claims.iat) || claims.iat <= 0 || claims.iat > now ||
      claims.exp !== claims.iat + LIFETIME_SECONDS || session.expiresAt <= now ||
      !Object.entries(binding(actorId, session, operation)).every(([key, value]) => claims[key] === value)) {
    throw new AccountStatusError("REAUTH_REQUIRED");
  }
}
