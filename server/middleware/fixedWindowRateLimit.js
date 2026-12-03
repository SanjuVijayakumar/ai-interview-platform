// Return the remaining wait in milliseconds, or zero after admitting the attempt.
export function createFixedWindowRateLimit({ limit, windowMs, maxKeys }) {
  const attempts = new Map();

  return (key, now) => {
    let entry = attempts.get(key);
    if (!entry || entry.until <= now) {
      attempts.delete(key);
      // Insertion order is expiry order for a fixed window and a monotonic clock.
      for (const [oldestKey, oldest] of attempts) {
        if (oldest.until > now) break;
        attempts.delete(oldestKey);
      }
      if (attempts.size >= maxKeys) return attempts.values().next().value.until - now;

      entry = { count: 0, until: now + windowMs };
      attempts.set(key, entry);
    }
    if (entry.count >= limit) return entry.until - now;
    entry.count += 1;
    return 0;
  };
}
