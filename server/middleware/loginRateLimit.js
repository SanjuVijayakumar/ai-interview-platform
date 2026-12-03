import { createHash } from "node:crypto";
import { isIPv4 } from "node:net";
import { createFixedWindowRateLimit } from "./fixedWindowRateLimit.js";

export function normalizeLoginEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

export function createLoginRateLimit(now = () => performance.now()) {
  const takeIp = createFixedWindowRateLimit({ limit: 30, windowMs: 60_000, maxKeys: 4096 });
  const takeEmail = createFixedWindowRateLimit({ limit: 10, windowMs: 300_000, maxKeys: 8192 });

  return (req, res, next) => {
    // Forwarded headers are caller-controlled without a verified proxy topology.
    const address = req.socket.remoteAddress || "unknown";
    const mapped = address.startsWith("::ffff:") ? address.slice(7) : "";
    const ip = isIPv4(mapped) ? mapped : address;
    const time = now();
    let wait = takeIp(ip, time);
    if (wait === 0) {
      const email = normalizeLoginEmail(req.body?.email);
      if (email) {
        const key = createHash("sha256").update(email).digest("hex");
        wait = takeEmail(key, time);
      }
    }
    if (wait === 0) return next();

    res.set("Retry-After", String(Math.ceil(wait / 1000)));
    res.set("Cache-Control", "no-store");
    return res.status(429).json({ success: false, message: "Too many sign-in attempts. Wait and try again." });
  };
}
