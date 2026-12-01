import mongoose from "mongoose";
import AIOperation from "../models/AIOperation.js";
import {
  AI_INVOCATION_FIELDS, AI_INVOCATION_LIMITS, AI_OPERATION_FIELDS, AI_TELEMETRY_ENUMS,
  isApprovedModelLabel,
} from "../utils/aiTelemetryMetadata.js";
import { parseQuery } from "./adminInterviewsService.js";

const DAY = 86_400_000;
const RETENTION_DAYS = 90;
const OPEN_THRESHOLD = 30 * 60_000;
const QUERY_BUDGET_MS = 3000;
const TYPES = Object.keys(AI_INVOCATION_LIMITS);
const { providers: PROVIDERS, terminalStages: STAGES, providerErrors: PROVIDER_ERRORS, operationErrors: OPERATION_ERRORS } = AI_TELEMETRY_ENUMS;
const OUTCOMES = ["succeeded", "failed", "cancelled", "incomplete", "in_progress"];
const INVOCATION_OUTCOMES = ["succeeded", "failed", "cancelled", "unobserved"];
const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\z";
const SORT = { startedAt: -1, _id: -1 };
const TOKEN_FIELDS = { input: "inputTokens", output: "outputTokens", total: "totalTokens" };
const FILTERS = { operationType: TYPES, provider: [...PROVIDERS, "unresolved"] };
const HISTORY_FILTERS = { outcome: OUTCOMES, terminalStage: STAGES, errorCategory: OPERATION_ERRORS };
const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const isAIMonitoringId = AI_OPERATION_FIELDS._id.valid;

function parseDate(value) {
  if (typeof value !== "string" || !iso.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value ? date : null;
}

export function parseAIMonitoringQuery(raw, kind, now = new Date()) {
  const filters = kind === "history" ? { ...FILTERS, ...HISTORY_FILTERS } : FILTERS;
  const keys = kind === "detail" ? [] : ["from", "to", ...Object.keys(filters)];
  if (kind === "history") keys.push("page", "limit");
  const parsed = parseQuery(raw, keys);
  if (!parsed) return null;
  const { params, pagination } = parsed;
  const selected = {};
  for (const [key, values] of Object.entries(filters)) {
    if (!params.has(key)) continue;
    const value = params.get(key);
    if (!values.includes(value)) return null;
    selected[key] = value;
  }
  const retentionStart = new Date(now.getTime() - RETENTION_DAYS * DAY);
  const from = params.has("from") ? parseDate(params.get("from")) : new Date(now.getTime() - 7 * DAY);
  const to = params.has("to") ? parseDate(params.get("to")) : now;
  if (params.has("from") !== params.has("to") || !from || !to || from >= to || to > now || to - from > 31 * DAY) return null;
  return { now, retentionStart, from, to, effectiveFrom: new Date(Math.max(from, retentionStart)), ...pagination, ...selected };
}

const member = (field, values) => ({ $in: [field, values] });
const type = (field, bsonType) => ({ $eq: [{ $type: field }, bsonType] });
const numberBetween = (field, min, max) => ({
  $cond: [{ $isNumber: field }, { $and: [
    { $gte: [field, min] }, { $lte: [field, max] }, { $eq: [field, { $trunc: field }] },
  ] }, false],
});
const integer = (field, min, max) => ({ $cond: [numberBetween(field, min, max), { $toDouble: field }, null] });
const boundedText = (field) => ({ $cond: [type(field, "string"),
  { $cond: [{ $lte: [{ $strLenBytes: field }, 80] }, field, null] }, null] });
const dateBetween = (field, from, to) => ({ $and: [type(field, "date"), { $gte: [field, from] }, { $lte: [field, to] }] });
const endOfCalendar = new Date("9999-12-31T23:59:59.999Z");

function selection(query, operationId) {
  const { now, retentionStart, effectiveFrom, to, operationType, provider, outcome, terminalStage, errorCategory } = query;
  const cutoff = new Date(now.getTime() - OPEN_THRESHOLD);
  const filter = {
    _id: operationId ?? { $regex: UUID_PATTERN },
    startedAt: operationId ? { $gte: retentionStart, $lt: now } : { $gte: effectiveFrom, $lt: to },
    expiresAt: { $gt: now },
    schemaVersion: 1,
    operationType: operationType ?? { $in: TYPES },
    outcome: { $in: ["open", ...OUTCOMES.slice(0, 3)] },
    $expr: { $and: [
      type("$startedAt", "date"), type("$expiresAt", "date"),
      { $eq: ["$schemaVersion", 1] }, member("$operationType", TYPES),
      member("$outcome", ["open", ...OUTCOMES.slice(0, 3)]),
      { $cond: [{ $eq: ["$operationType", "question_generation"] },
        { $eq: ["$trigger", "generate"] }, member("$trigger", ["initial_claim", "explicit_retry"])] },
    ] },
  };
  if (provider === "unresolved") filter.$expr.$and.push({ $not: [member("$provider", PROVIDERS)] });
  else if (provider) {
    filter.provider = provider;
    filter.$expr.$and.push({ $eq: ["$provider", provider] });
  }
  if (["in_progress", "incomplete"].includes(outcome)) {
    filter.outcome = "open";
    Object.assign(filter.startedAt, outcome === "incomplete" ? { $lte: cutoff } : { $gt: cutoff });
  } else if (outcome) filter.outcome = outcome;
  for (const [field, value] of Object.entries({ terminalStage, errorCategory })) {
    if (value) {
      filter.outcome = outcome ?? { $in: OUTCOMES.slice(0, 3) };
      if (["in_progress", "incomplete"].includes(outcome)) filter.outcome = { $in: [] };
      filter[field] = value;
      filter.$expr.$and.push({ $eq: ["$" + field, value] });
    }
  }
  return { $match: filter };
}

const operationLimit = { $cond: [{ $eq: ["$operationType", "question_generation"] }, 3, 5] };
const captured = {
  $filter: {
    input: { $cond: [{ $and: [{ $ne: ["$outcome", "open"] }, member("$invocationCapture", ["complete", "truncated"]), { $isArray: "$invocations" }] },
      { $slice: ["$invocations", operationLimit] }, []] },
    as: "inv",
    cond: { $and: [
      member("$$inv.provider", PROVIDERS), { $eq: ["$$inv.provider", "$provider"] },
      member("$$inv.outcome", INVOCATION_OUTCOMES),
      dateBetween("$$inv.startedAt", "$startedAt", endOfCalendar),
      type("$completedAt", "date"), { $lte: ["$$inv.startedAt", "$completedAt"] },
      numberBetween("$$inv.invocationOrdinal", 1, operationLimit), numberBetween("$$inv.applicationRetryOrdinal", 0, 2),
    ] },
  },
};

function projection(query, detail = false, summary = false) {
  const cutoff = new Date(query.now.getTime() - OPEN_THRESHOLD);
  const open = { $eq: ["$outcome", "open"] };
  const terminal = (value) => ({ $cond: [open, null, value] });
  const fields = {
    _id: 1, schemaVersion: { $literal: 1 }, operationType: 1, trigger: 1, startedAt: 1,
    completedAt: terminal({ $cond: [dateBetween("$completedAt", "$startedAt", endOfCalendar), "$completedAt", null] }),
    durationMs: terminal(integer("$durationMs", 0, 604_800_000)),
    outcome: { $cond: [open, { $cond: [{ $lte: ["$startedAt", cutoff] }, "incomplete", "in_progress"] }, "$outcome"] },
    terminalStage: terminal({ $cond: [member("$terminalStage", STAGES), "$terminalStage", null] }),
    errorCategory: terminal({ $cond: [member("$errorCategory", OPERATION_ERRORS), "$errorCategory", null] }),
    cancellationReason: terminal(boundedText("$cancellationReason")), httpStatus: terminal(integer("$httpStatus", 100, 599)),
    persistenceOutcome: terminal(boundedText("$persistenceOutcome")),
    provider: { $cond: [member("$provider", PROVIDERS), "$provider", null] },
    configuredModel: boundedText("$configuredModel"),
    invocationCapture: { $cond: [open, "pending", { $cond: [member("$invocationCapture", ["complete", "truncated"]),
      "$invocationCapture", "truncated"] }] },
    observedInvocationCount: { $size: captured },
    observedApplicationRetryCount: { $size: { $filter: { input: captured, as: "inv",
      cond: { $gt: ["$$inv.applicationRetryOrdinal", 0] } } } },
  };
  if (detail || summary) {
    fields.invocations = { $map: { input: captured, as: "inv", in: {
      provider: "$$inv.provider", outcome: "$$inv.outcome", startedAt: "$$inv.startedAt",
      applicationRetryOrdinal: integer("$$inv.applicationRetryOrdinal", 0, 2),
      errorCategory: { $cond: [member("$$inv.errorCategory", PROVIDER_ERRORS), "$$inv.errorCategory", null] },
      ...Object.fromEntries(Object.values(TOKEN_FIELDS).map((key) => [key, integer("$$inv." + key, 0, 1_000_000_000)])),
      ...(detail ? {
        invocationOrdinal: integer("$$inv.invocationOrdinal", 1, operationLimit),
        batchOrdinal: integer("$$inv.batchOrdinal", 1, 5),
        configuredModel: boundedText("$$inv.configuredModel"),
        durationMs: integer("$$inv.durationMs", 0, 604_800_000),
        upstreamHttpStatus: integer("$$inv.upstreamHttpStatus", 100, 599),
      } : {}),
    } } };
  }
  if (summary) return { $project: Object.fromEntries(
    ["operationType", "outcome", "durationMs", "provider", "terminalStage", "errorCategory", "invocationCapture", "invocations"]
      .map((key) => [key, fields[key]]).concat([["_id", 0]]),
  ) };
  return { $project: fields };
}

const serializeTime = (value) => value instanceof Date && Number.isFinite(value.getTime()) && iso.test(value.toISOString()) ? value.toISOString() : null;
const scalar = (value, definition) => definition.valid(value) ? (definition.type === Date ? serializeTime(value) : value) : null;
const projectedRowFields = Object.keys(AI_OPERATION_FIELDS).filter((key) => !["_id", "outcome", "expiresAt", "configuredModel"].includes(key));
const modelLabel = (row) => isApprovedModelLabel(row.provider, row.configuredModel) ? row.configuredModel : null;

function serializeRow(row, detail = false) {
  const result = { id: row._id,
    ...Object.fromEntries(projectedRowFields.map((key) => [key, scalar(row[key], AI_OPERATION_FIELDS[key])])),
    outcome: row.outcome, configuredModel: modelLabel(row),
    observedInvocationCount: row.invocationCapture === "pending" ? null : row.observedInvocationCount,
    observedApplicationRetryCount: row.invocationCapture === "pending" ? null : row.observedApplicationRetryCount,
  };
  if (detail) result.invocations = row.invocations.map((entry) => ({
    ...Object.fromEntries(Object.entries(AI_INVOCATION_FIELDS).map(([key, definition]) => [key, scalar(entry[key], definition)])),
    configuredModel: modelLabel(entry),
    usageAvailability: (() => {
      const known = Object.values(TOKEN_FIELDS).filter((key) => entry[key] !== null).length;
      return known === 3 ? "reported" : known ? "partial" : "unavailable";
    })(),
    sdkRetryObservability: entry.provider === "openai" ? "unknown" : "single_transport_configured",
  }));
  return result;
}

function durationPipeline(partition) {
  const percentile = (percent) => ({ $min: { $cond: [
    { $gte: [{ $multiply: ["$rank", 100] }, { $multiply: ["$samples", percent] }] }, "$_id.ms", null,
  ] } });
  return [
    { $match: { durationMs: { $ne: null } } },
    { $group: { _id: { type: partition ? "$operationType" : null, ms: "$durationMs" }, n: { $sum: 1 } } },
    { $setWindowFields: { partitionBy: "$_id.type", sortBy: { "_id.ms": 1 }, output: {
      rank: { $sum: "$n", window: { documents: ["unbounded", "current"] } },
      samples: { $sum: "$n", window: { documents: ["unbounded", "unbounded"] } },
    } } },
    { $group: { _id: "$_id.type", sampleCount: { $sum: "$n" }, sum: { $sum: { $multiply: ["$n", "$_id.ms"] } },
      p50Ms: percentile(50), p95Ms: percentile(95) } },
  ];
}

const countWhen = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });
const groupErrors = (fields) => ({ $group: { _id: fields, count: { $sum: 1 } } });
const breakdownOrder = (rows, keys, order) => rows.sort((a, b) => {
  for (const [index, key] of keys.entries()) {
    const difference = order[index].indexOf(a[key]) - order[index].indexOf(b[key]);
    if (difference) return difference;
  }
  return 0;
});

export function buildAIMonitoringSummaryPipeline(query) {
  return [selection(query), projection(query, false, true), { $facet: {
    operations: [{ $group: { _id: { type: "$operationType", outcome: "$outcome" }, count: { $sum: 1 } } }],
    duration: durationPipeline(false),
    durationByType: durationPipeline(true),
    truncated: [{ $match: { invocationCapture: "truncated" } }, { $group: { _id: "$provider", count: { $sum: 1 } } }],
    invocations: [{ $unwind: "$invocations" }, { $group: {
      _id: "$invocations.provider",
      observed: { $sum: 1 },
      ...Object.fromEntries(INVOCATION_OUTCOMES.map((outcome) => [outcome, countWhen({ $eq: ["$invocations.outcome", outcome] })])),
      observedApplicationRetries: countWhen({ $gt: ["$invocations.applicationRetryOrdinal", 0] }),
      lastObservedAt: { $max: "$invocations.startedAt" },
      ...Object.fromEntries(Object.entries(TOKEN_FIELDS).flatMap(([metric, key]) => [
        [metric + "Known", countWhen({ $ne: ["$invocations." + key, null] })],
        [metric + "Tokens", { $sum: { $toDecimal: "$invocations." + key } }],
      ])),
    } }],
    operationErrors: [{ $match: { outcome: "failed", terminalStage: { $ne: null }, errorCategory: { $ne: null } } },
      groupErrors({ stage: "$terminalStage", category: "$errorCategory" })],
    providerErrors: [{ $unwind: "$invocations" }, { $match: { "invocations.outcome": "failed", "invocations.errorCategory": { $ne: null } } },
      groupErrors({ provider: "$invocations.provider", category: "$invocations.errorCategory" })],
  } }];
}

const rate = (numerator, denominator) => denominator ? numerator / denominator : null;
const safeCount = (value) => {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Monitoring count outside safe range.");
  return value;
};

function operationMetrics(rows) {
  const counts = Object.fromEntries(OUTCOMES.map((outcome) => [outcome, safeCount(rows
    .filter((row) => row._id.outcome === outcome).reduce((total, row) => total + row.count, 0))]));
  const { in_progress: inProgress, ...rest } = counts;
  return { recorded: safeCount(Object.values(counts).reduce((a, b) => a + b, 0)), ...rest, inProgress,
    successRate: rate(rest.succeeded, rest.succeeded + rest.failed) };
}

function durationMetrics(row) {
  if (!row) return { sampleCount: 0, averageMs: null, p50Ms: null, p95Ms: null };
  return { sampleCount: safeCount(row.sampleCount), averageMs: row.sum / row.sampleCount, p50Ms: row.p50Ms, p95Ms: row.p95Ms };
}

export function safeTokenTotal(value) {
  const number = Number(value.toString());
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function invocationMetrics(rows, truncatedOperationCount) {
  const counts = Object.fromEntries(["observed", ...INVOCATION_OUTCOMES, "observedApplicationRetries"].map((key) =>
    [key, safeCount(rows.reduce((sum, row) => sum + row[key], 0))]));
  const last = rows.reduce((latest, row) => !latest || row.lastObservedAt > latest ? row.lastObservedAt : latest, null);
  const usage = Object.fromEntries(Object.keys(TOKEN_FIELDS).map((metric) => {
    const knownInvocations = safeCount(rows.reduce((sum, row) => sum + row[metric + "Known"], 0));
    // The database sums exact Decimal128 integers per provider. Sum safe subtotals with BigInt.
    const subtotals = rows.map((row) => safeTokenTotal(row[metric + "Tokens"]));
    const sum = subtotals.includes(null) ? null : subtotals.reduce((total, part) => total + BigInt(part), 0n);
    return [metric, { tokens: knownInvocations && sum !== null ? safeTokenTotal(sum) : null,
      knownInvocations, coverageRate: rate(knownInvocations, counts.observed) }];
  }));
  return { invocations: { ...counts, observedSuccessRate: rate(counts.succeeded, counts.succeeded + counts.failed),
    truncatedOperationCount: safeCount(truncatedOperationCount), lastObservedAt: serializeTime(last) }, usage };
}

function summarize(query, aggregate = {}) {
  const { operations = [], duration = [], durationByType = [], truncated = [], invocations = [], operationErrors = [], providerErrors = [] } = aggregate;
  const truncatedCount = (rows) => rows.reduce((total, row) => total + row.count, 0);
  return { ...context(query), operations: operationMetrics(operations), duration: durationMetrics(duration[0]),
    ...invocationMetrics(invocations, truncatedCount(truncated)),
    byOperationType: TYPES.filter((type) => !query.operationType || type === query.operationType).map((operationType) => ({
      operationType, operations: operationMetrics(operations.filter((row) => row._id.type === operationType)),
      duration: durationMetrics(durationByType.find((row) => row._id === operationType)),
    })),
    byProvider: PROVIDERS.filter((provider) => !query.provider || query.provider === provider).map((provider) => ({
      provider, ...invocationMetrics(invocations.filter((row) => row._id === provider),
        truncatedCount(truncated.filter((row) => row._id === provider))),
    })),
    operationErrors: breakdownOrder(operationErrors.map(({ _id, count }) => ({ ..._id, count: safeCount(count) })),
      ["stage", "category"], [STAGES, OPERATION_ERRORS]),
    providerErrors: breakdownOrder(providerErrors.map(({ _id, count }) => ({ ..._id, count: safeCount(count) })),
      ["provider", "category"], [PROVIDERS, PROVIDER_ERRORS]),
  };
}

function context({ now, from, to, effectiveFrom }) {
  return { window: {
    requested: { from: from.toISOString(), to: to.toISOString() },
    effective: effectiveFrom < to ? { from: effectiveFrom.toISOString(), to: to.toISOString() } : null,
  }, coverage: { generatedAt: now.toISOString(), collectionStartedAt: null, retentionDays: RETENTION_DAYS,
    mode: "best_effort", sdkRetryCoverage: "partial" } };
}

export function buildAIMonitoringHistoryPipeline(query) {
  return [selection(query), { $sort: SORT }, { $facet: {
    rows: [{ $skip: (query.page - 1) * query.limit }, { $limit: query.limit }, projection(query)],
    totals: [{ $count: "count" }],
  } }];
}

async function readCollection() {
  const deadline = performance.now() + QUERY_BUDGET_MS;
  const options = () => {
    const timeoutMS = Math.floor(deadline - performance.now());
    if (timeoutMS <= 0) throw Object.assign(new Error(), { code: 50 });
    return { timeoutMS, readPreference: "primary" };
  };
  const db = mongoose.connection.readyState === 1 && mongoose.connection.db;
  const name = AIOperation.collection.name;
  if (!db || !await db.listCollections({ name, type: "collection" }, { ...options(), nameOnly: true }).hasNext()) {
    throw Object.assign(new Error(), { name: "MongoNotConnectedError" });
  }
  return (pipeline) => db.collection(name).aggregate(pipeline, {
    ...options(), allowDiskUse: false, collation: { locale: "simple" },
  }).toArray();
}

export async function getAIMonitoringSummary(query) {
  const read = await readCollection();
  const [result] = query.effectiveFrom < query.to ? await read(buildAIMonitoringSummaryPipeline(query)) : [];
  return summarize(query, result);
}

export async function getAIMonitoringHistory(query) {
  const read = await readCollection();
  const [result] = query.effectiveFrom < query.to ? await read(buildAIMonitoringHistoryPipeline(query)) : [];
  const totalRecords = safeCount(result?.totals[0]?.count ?? 0);
  return { ...context(query), operations: (result?.rows ?? []).map((row) => serializeRow(row)),
    pagination: { page: query.page, limit: query.limit, totalRecords, totalPages: Math.ceil(totalRecords / query.limit) } };
}

export async function getAIMonitoringDetails(id, query) {
  const read = await readCollection();
  const [row] = await read([selection(query, id), { $limit: 1 }, projection(query, true)]);
  return row ? { operation: serializeRow(row, true) } : null;
}
