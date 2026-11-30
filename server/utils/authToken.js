import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { isAccountVersion } from "./accountState.js";

export const TOKEN_FORMAT_VERSION = 1;
export const TOKEN_ALGORITHM = "HS256";
export const TOKEN_ISSUER = "prepx";
export const TOKEN_AUDIENCE = "prepx-api";

export function isSupportedRole(role) {
  return role === "user" || role === "admin";
}

function hasRequiredClaims(claims, now) {
  return claims &&
    typeof claims.userId === "string" &&
    mongoose.isObjectIdOrHexString(claims.userId) &&
    isSupportedRole(claims.role) &&
    claims.tokenVersion === TOKEN_FORMAT_VERSION &&
    isAccountVersion(claims.authVersion) &&
    typeof claims.jti === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(claims.jti) &&
    claims.iss === TOKEN_ISSUER &&
    claims.aud === TOKEN_AUDIENCE &&
    Number.isSafeInteger(claims.iat) &&
    claims.iat > 0 &&
    claims.iat <= now &&
    Number.isSafeInteger(claims.exp) &&
    claims.exp > claims.iat;
}

export function issueAuthToken({ userId, role, authVersion }) {
  const token = jwt.sign({ userId, role, authVersion, tokenVersion: TOKEN_FORMAT_VERSION },
    process.env.JWT_SECRET, {
      algorithm: TOKEN_ALGORITHM,
      issuer: TOKEN_ISSUER,
      audience: TOKEN_AUDIENCE,
      jwtid: randomUUID(),
      expiresIn: process.env.JWT_EXPIRES_IN || "1d",
    });
  verifyAuthToken(token);
  return token;
}

export function verifyAuthToken(token) {
  const now = Math.floor(Date.now() / 1000);
  const claims = jwt.verify(token, process.env.JWT_SECRET, {
    algorithms: [TOKEN_ALGORITHM],
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
    clockTimestamp: now,
    ignoreExpiration: true,
  });
  if (!hasRequiredClaims(claims, now)) throw new jwt.JsonWebTokenError("Invalid authentication claims");
  if (claims.exp <= now) throw new jwt.TokenExpiredError("Authentication token expired", new Date(claims.exp * 1000));
  return claims;
}
