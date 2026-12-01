import { isAIOperationSnapshot } from "../../utils/aiTelemetryMetadata.js";
import { reportTelemetry } from "./aiTelemetryDiagnostics.js";
import { TelemetryWriteError } from "./aiTelemetryRepository.js";

const writeResults = ["duplicate", "conflict", "disabled", "unprovisioned"];
const writeErrors = ["invalid_metadata", "persistence_failure", "write_deadline"];

export function createAIOperationQueue({
  repository, report, maxQueued = 256, maxConcurrent = 2, maxRetries = 1,
  writeTimeoutMs = 250, shutdownTimeoutMs = 1000,
  schedule = setTimeout, unschedule = clearTimeout,
} = {}) {
  if (![maxQueued, maxConcurrent, writeTimeoutMs, shutdownTimeoutMs].every((value) =>
    Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647) ||
    ![0, 1].includes(maxRetries) || typeof repository?.write !== "function") {
    throw new TypeError("Invalid telemetry queue configuration.");
  }
  const pending = [];
  const active = new Set();
  let scheduled = false;
  let closing = false;
  let stopped = false;
  let drain, shutdownTimer;
  const notify = (reason) => reportTelemetry(report, "queue", reason);
  const state = () => ({ queued: pending.length, active: active.size, closing });

  function finishDrain() {
    if (!drain || stopped) return;
    stopped = true;
    if (shutdownTimer !== undefined) unschedule(shutdownTimer);
    drain.resolve(state());
  }

  function pumpSoon() {
    if (scheduled || stopped) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      while (pending.length && active.size < maxConcurrent && !stopped) {
        const snapshot = pending.shift();
        const job = {};
        active.add(job);
        void run(job, snapshot).catch(() => notify("persistence_failure")).finally(() => {
          active.delete(job);
          pumpSoon();
        });
      }
      if (closing && !pending.length && !active.size) finishDrain();
    });
  }

  async function run(job, snapshot) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      let expired = false;
      job.controller = controller;
      job.timer = schedule(() => {
        job.timer = undefined;
        expired = true;
        notify("write_deadline");
        controller.abort();
      }, writeTimeoutMs);
      try {
        // Dates remain mutable even when frozen. Each write receives its own defensive copy.
        const result = await repository.write(structuredClone(snapshot), { timeoutMs: writeTimeoutMs, signal: controller.signal });
        if (writeResults.includes(result)) notify(result);
        return;
      } catch (error) {
        const recognized = error instanceof TelemetryWriteError && writeErrors.includes(error.reason);
        if (!expired && !stopped) notify(recognized ? error.reason : "persistence_failure");
        if (closing || expired || !recognized || !error.retryable) return;
      } finally {
        if (job.timer !== undefined) unschedule(job.timer);
        job.timer = undefined;
        job.controller = undefined;
      }
    }
  }

  function enqueue(snapshot) {
    if (closing) { notify("shutdown_drop"); return false; }
    let owned;
    try {
      if (!isAIOperationSnapshot(snapshot)) throw new TypeError();
      owned = structuredClone(snapshot);
      if (!isAIOperationSnapshot(owned)) throw new TypeError();
    } catch {
      notify("invalid_metadata");
      return false;
    }
    if (pending.length === maxQueued) {
      const displaced = owned.outcome === "open" ? -1 : pending.findIndex((item) => item.outcome === "open");
      notify("queue_capacity");
      if (displaced === -1) return false;
      pending.splice(displaced, 1);
    }
    pending.push(owned);
    pumpSoon();
    return true;
  }

  function shutdown() {
    if (drain) return drain.promise;
    closing = true;
    drain = Promise.withResolvers();
    if (!pending.length && !active.size) {
      finishDrain();
      return drain.promise;
    }
    shutdownTimer = schedule(() => {
      while (pending.length) { pending.pop(); notify("shutdown_drop"); }
      for (const job of active) {
        if (job.timer !== undefined) unschedule(job.timer);
        job.timer = undefined;
        notify("shutdown_drop");
        job.controller?.abort();
      }
      finishDrain();
    }, shutdownTimeoutMs);
    pumpSoon();
    return drain.promise;
  }

  return { enqueue, shutdown, state };
}
