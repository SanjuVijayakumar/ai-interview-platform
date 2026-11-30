const WINDOW_MS = 60_000;
const MAX_ACTORS = 2048;

export function createAccountStatusRateLimit(limit) {
  const attempts = new Map();
  return (actorId, now = Date.now()) => {
    let entry = attempts.get(actorId);
    if (!entry || entry.until <= now) {
      if (attempts.size >= MAX_ACTORS) {
        for (const [id, value] of attempts) {
          if (value.until <= now) attempts.delete(id);
        }
        if (attempts.size >= MAX_ACTORS) return false;
      }
      entry = { count: 0, until: now + WINDOW_MS };
      attempts.set(actorId, entry);
    }
    if (entry.count >= limit) return false;
    entry.count += 1;
    return true;
  };
}
