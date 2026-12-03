import { createFixedWindowRateLimit } from "./fixedWindowRateLimit.js";

const WINDOW_MS = 60_000;
const MAX_ACTORS = 2048;

export function createAccountStatusRateLimit(limit) {
  const take = createFixedWindowRateLimit({ limit, windowMs: WINDOW_MS, maxKeys: MAX_ACTORS });
  return (actorId, now = performance.now()) => take(actorId, now) === 0;
}
