import { isDeepStrictEqual } from "node:util";
import AIOperation from "../../models/AIOperation.js";
import { isAIOperationSnapshot } from "../../utils/aiTelemetryMetadata.js";

const COLLECTION = "ai_operations";
const retryableCodes = new Set([6, 7, 89, 91, 189, 262, 9001, 10107, 11600, 11602, 13435, 13436]);
const retryableNames = new Set([
  "MongoNetworkError", "MongoNetworkTimeoutError", "MongoServerSelectionError", "MongoWaitQueueTimeoutError",
  // A write concern error can be returned after the update has already committed.
  "MongoWriteConcernError",
]);

export class TelemetryWriteError extends Error {
  constructor(reason, retryable = false) {
    super("AI telemetry write did not complete.");
    this.name = "TelemetryWriteError";
    this.reason = reason;
    this.retryable = retryable;
  }
}

function normalizedWriteError(error, signal) {
  if (signal?.aborted || error?.name === "MongoOperationTimeoutError" || error?.code === 50) {
    return new TelemetryWriteError("write_deadline", !signal?.aborted);
  }
  if (error instanceof TelemetryWriteError) return error;
  return new TelemetryWriteError("persistence_failure", retryableCodes.has(error?.code) || retryableNames.has(error?.name));
}

export function createAIOperationRepository({ enabled = false, connection, now = () => performance.now() } = {}) {
  return {
    async write(snapshot, { timeoutMs = 250, signal } = {}) {
      if (enabled !== true) return "disabled";
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TelemetryWriteError("write_deadline");
      const deadline = now() + timeoutMs;
      const options = () => {
        const remaining = Math.floor(deadline - now());
        if (!Number.isFinite(remaining) || remaining < 1 || signal?.aborted) throw new TelemetryWriteError("write_deadline");
        return { timeoutMS: remaining, ...(signal ? { signal } : {}) };
      };
      try {
        // Query updates run validators on selected paths, so validate the complete document first.
        try {
          if (!isAIOperationSnapshot(snapshot)) throw new TypeError();
          snapshot = structuredClone(snapshot);
          if (!isAIOperationSnapshot(snapshot)) throw new TypeError();
          await new AIOperation(snapshot).validate();
        } catch { throw new TelemetryWriteError("invalid_metadata"); }
        const db = connection?.readyState === 1 ? connection.db : null;
        if (!db) throw new TelemetryWriteError("persistence_failure", true);
        const exists = await db.listCollections({ name: COLLECTION, type: "collection" },
          { ...options(), nameOnly: true, readPreference: "primary" }).hasNext();
        if (!exists) return "unprovisioned";
        const collection = db.collection(COLLECTION);
        const { _id, schemaVersion, operationType, trigger, startedAt, expiresAt, ...terminal } = snapshot;
        const admission = { _id, schemaVersion, operationType, trigger, startedAt, expiresAt };
        const writeOptions = () => ({ ...options(), writeConcern: { w: 1 } });
        if (snapshot.outcome === "open") {
          try {
            const result = await collection.updateOne({ _id }, { $setOnInsert: snapshot }, { ...writeOptions(), upsert: true });
            return result.upsertedCount === 1 ? "written" : "duplicate";
          } catch (error) {
            if (error?.code === 11000) return "duplicate";
            throw error;
          }
        }
        const filter = { ...admission, outcome: "open" };
        try {
          await collection.updateOne(filter, { $setOnInsert: admission, $set: terminal }, { ...writeOptions(), upsert: true });
          return "written";
        } catch (error) {
          if (error?.code !== 11000) throw error;
        }
        // A concurrent start can win the insert race. The same admission predicate fences finalization.
        const settled = await collection.updateOne(filter, { $set: terminal }, writeOptions());
        if (settled.matchedCount === 1) return "written";
        const existing = await collection.findOne({ _id }, { ...options(), readPreference: "primary",
          projection: Object.fromEntries(Object.keys(snapshot).map((key) => [key, 1])) });
        return isDeepStrictEqual(existing, snapshot) ? "duplicate" : "conflict";
      } catch (error) {
        throw normalizedWriteError(error, signal);
      }
    },
  };
}
