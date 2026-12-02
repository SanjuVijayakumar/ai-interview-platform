import assert from "node:assert/strict";
import test from "node:test";
import { createServerShutdown } from "../config/serverShutdown.js";

test("shutdown stops accepting HTTP, drains the recorder, then disconnects MongoDB", async () => {
  const calls = [];
  const drain = Promise.withResolvers();
  const shutdown = createServerShutdown({
    server: {
      close(callback) { calls.push("http"); callback(); },
      closeAllConnections() { assert.fail("HTTP drained before the grace period"); },
    },
    recorder: { shutdown() { calls.push("recorder"); return drain.promise; } },
    disconnect: async () => { calls.push("mongo"); },
  });
  const pending = shutdown();
  assert.equal(shutdown(), pending);
  await Promise.resolve();
  assert.deepEqual(calls, ["http", "recorder"]);
  drain.resolve();
  await pending;
  assert.deepEqual(calls, ["http", "recorder", "mongo"]);
});

test("shutdown closes lingering HTTP connections before draining and disconnecting", async () => {
  const calls = [];
  const shutdown = createServerShutdown({
    server: {
      close() { calls.push("http"); },
      closeAllConnections() { calls.push("force-http"); },
    },
    recorder: { shutdown: async () => { calls.push("recorder"); throw Error("Synthetic failure"); } },
    disconnect: async () => { calls.push("mongo"); },
    httpGraceMs: 5,
  });
  await assert.rejects(shutdown(), /Synthetic failure/);
  assert.deepEqual(calls, ["http", "force-http", "recorder", "mongo"]);
});
