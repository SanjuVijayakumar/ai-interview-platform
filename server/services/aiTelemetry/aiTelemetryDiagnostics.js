const reasons = Object.freeze({
  recorder: ["active_capacity", "invalid_metadata", "truncated_capture", "abandoned", "shutdown_drop"],
  queue: ["queue_capacity", "invalid_metadata", "persistence_failure", "write_deadline", "duplicate", "conflict", "disabled", "unprovisioned", "shutdown_drop"],
});
const MAX_COUNT = 2_147_483_647;

export function createTelemetryDiagnostics({ emit, now = () => performance.now(), intervalMs = 60_000 } = {}) {
  const counters = new Map();
  return (stage, reason) => {
    if (!Object.hasOwn(reasons, stage) || !reasons[stage].includes(reason)) return;
    const key = stage + ":" + reason;
    const entry = counters.get(key) ?? { count: 0, lastReportedAt: -Infinity };
    counters.set(key, entry);
    entry.count = Math.min(MAX_COUNT, entry.count + 1);
    try {
      const time = now();
      if (!Number.isFinite(time) || entry.reporting || time - entry.lastReportedAt < intervalMs || typeof emit !== "function") return;
      entry.lastReportedAt = time;
      const result = emit({ event: "ai_telemetry_diagnostic", stage, reason, count: entry.count });
      entry.reporting = true;
      const settle = () => { entry.reporting = false; };
      void Promise.resolve(result).then(settle, settle);
    } catch {
      // Diagnostic reporting is best effort and cannot affect the recorder.
    }
  };
}

export function reportTelemetry(report, stage, reason) {
  try {
    if (report) void Promise.resolve(report(stage, reason)).catch(() => {});
  } catch {
    // Keep injected reporting failures isolated as well.
  }
}
