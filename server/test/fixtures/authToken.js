import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";

export function signTestToken(secret, claims, { expired = false, ...options } = {}) {
  if (typeof claims === "string") return jwt.sign(claims, secret);
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    role: "user",
    authVersion: 0,
    tokenVersion: 1,
    jti: randomUUID(),
    iss: "prepx",
    aud: "prepx-api",
    iat: now - 60,
    exp: expired ? now - 1 : now + 3600,
    ...claims,
  };
  for (const key of Object.keys(payload)) {
    if (payload[key] === undefined) delete payload[key];
  }
  return jwt.sign(payload, secret, { algorithm: "HS256", ...options });
}
