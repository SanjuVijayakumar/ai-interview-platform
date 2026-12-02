import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import mongoose from "mongoose";

const COLLECTION = "ai_operations";
const DATABASE = "ai_interview_platform";
const INDEX = "startedAt_-1__id_-1";
const SORT_KEY = { startedAt: -1, _id: -1 };
const OPTIONS = { timeoutMS: 15000 };

class ProvisioningError extends Error {}
const stop = (message) => { throw new ProvisioningError(message); };
const matchesKey = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
const compatible = (index) => Object.keys(index).every((key) => ["v", "name", "key"].includes(key));

async function inspect(db) {
  const entries = await db.listCollections({ name: COLLECTION }, OPTIONS).toArray();
  if (entries.length === 0) return { collection: false, indexes: [], sortIndex: false };
  const [entry] = entries;
  if (entry.type !== "collection" || Object.keys(entry.options ?? {}).length) {
    stop("The telemetry namespace is incompatible. Expected an ordinary collection with default options.");
  }
  const indexes = await db.collection(COLLECTION).listIndexes(OPTIONS).toArray();
  const primary = indexes.find(({ name }) => name === "_id_");
  if (!primary || !matchesKey(primary.key, { _id: 1 }) || !compatible(primary)) {
    stop("The telemetry collection has an incompatible _id index.");
  }
  const additional = indexes.filter(({ name }) => name !== "_id_");
  if (additional.length > 1 || additional.some((index) => !matchesKey(index.key, SORT_KEY) || !compatible(index))) {
    stop("Unexpected or incompatible telemetry indexes exist. Review them before provisioning.");
  }
  return { collection: true, indexes: indexes.map(({ key }) => key), sortIndex: additional.length === 1 };
}

export async function provisionAITelemetry(db, { apply = false } = {}) {
  const existing = await inspect(db);
  const planned = [!existing.collection && "create_collection", !existing.sortIndex && "create_sort_index"].filter(Boolean);
  if (!apply || !planned.length) return { mode: apply ? "apply" : "inspect", ...existing, planned };

  if (!existing.collection) {
    try { await db.createCollection(COLLECTION, OPTIONS); }
    catch (error) { if (error?.code !== 48) throw error; }
  }
  const current = await inspect(db);
  if (!current.collection) stop("The telemetry collection disappeared during provisioning.");
  if (!current.sortIndex) await db.collection(COLLECTION).createIndex(SORT_KEY, { ...OPTIONS, name: INDEX });
  const result = await inspect(db);
  if (!result.sortIndex) stop("The telemetry sort index could not be verified.");
  return { mode: "apply", ...result, planned: [] };
}

export function parseProvisioningArgs(args) {
  const [flag, database, mode, ...extra] = args;
  if (flag !== "--database" || !database || (mode !== undefined && mode !== "--apply") || extra.length) {
    stop("Usage: node scripts/provisionAITelemetry.js --database <expected-database> [--apply]");
  }
  return { database, apply: mode === "--apply" };
}

async function resolveTarget(database) {
  const disposable = /^a7_telemetry_test_[a-f0-9]{8,24}$/.test(database);
  if (!disposable && database !== DATABASE) stop("The requested database is outside the PrepX telemetry provisioning scope.");
  let uri = disposable ? process.env.AI_TELEMETRY_TEST_URI : process.env.MONGO_URI;
  if (!disposable && uri === undefined) {
    try { uri = parse(await readFile(new URL("../.env", import.meta.url))).MONGO_URI; }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
  }
  let target;
  try { target = new URL(uri); } catch { stop("A valid MongoDB target is required."); }
  const port = Number(target.port || 27017);
  if (target.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(target.hostname) ||
      target.pathname !== "/" + database || target.hash || (disposable ? port <= 1023 || port === 27017 : port !== 27017)) {
    stop("The configured target does not match the expected loopback database.");
  }
  if (disposable && (target.username || target.password || target.search || target.hostname !== "127.0.0.1")) {
    stop("Disposable mode requires a credential-free isolated loopback target.");
  }
  return { uri, port, disposable };
}

async function verifyServer(db, { port, disposable }) {
  const admin = db.admin();
  const hello = await admin.command({ hello: 1 }, OPTIONS);
  if (hello.setName || hello.msg === "isdbgrid" || !hello.isWritablePrimary) stop("Expected a writable standalone MongoDB server.");
  const { parsed } = await admin.command({ getCmdLineOpts: 1 }, OPTIONS);
  if (Number(parsed.net?.port ?? 27017) !== port) stop("MongoDB port could not be verified.");
  if (!disposable) return;
  const pid = Number(process.env.AI_TELEMETRY_TEST_PID);
  const path = process.env.AI_TELEMETRY_TEST_DBPATH ?? "";
  const status = await admin.command({ serverStatus: 1 }, OPTIONS);
  if (!Number.isSafeInteger(pid) || pid <= 0 || Number(status.pid) !== pid ||
      basename(path) !== "db" || !/^\.a7-mongo-[a-f0-9]{32}$/.test(basename(dirname(path))) ||
      !parsed.storage?.dbPath || resolve(parsed.storage.dbPath) !== resolve(path) || parsed.net?.bindIp !== "127.0.0.1") {
    stop("The disposable MongoDB identity could not be verified.");
  }
}

async function main() {
  const { database, apply } = parseProvisioningArgs(process.argv.slice(2));
  const target = await resolveTarget(database);
  const client = new mongoose.mongo.MongoClient(target.uri, { directConnection: true, serverSelectionTimeoutMS: 2000, retryWrites: false });
  try {
    await client.connect();
    const db = client.db();
    if (db.databaseName !== database) stop("The connected database does not match the expected database.");
    await verifyServer(db, target);
    console.log(JSON.stringify({ database, port: target.port, ...await provisionAITelemetry(db, { apply }) }));
  } finally { await client.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof ProvisioningError ? error.message : "Telemetry provisioning could not be verified. Inspect before retrying.");
    process.exitCode = 1;
  });
}
