import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";
import { json, success } from "./adminInterviewFixtures.js";

export const root = "/admin/ai-monitoring";
export const day = 86_400_000;
export const edit = (label, value) => fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
export const button = (name) => screen.getByRole("button", { name, exact: true });
export const operationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export function context(params, generatedAt = new Date().toISOString()) {
  const from = params.get("from") ?? new Date(Date.parse(generatedAt) - 7 * day).toISOString();
  const to = params.get("to") ?? generatedAt;
  const clipped = new Date(Math.max(Date.parse(from), Date.parse(generatedAt) - 90 * day)).toISOString();
  return { window: { requested: { from, to }, effective: clipped < to ? { from: clipped, to } : null },
    coverage: { generatedAt, collectionStartedAt: null, retentionDays: 90, mode: "best_effort", sdkRetryCoverage: "partial" } };
}

const noOperations = { recorded: 0, succeeded: 0, failed: 0, cancelled: 0, inProgress: 0, incomplete: 0, successRate: null };
const noDuration = { sampleCount: 0, averageMs: null, p50Ms: null, p95Ms: null };
const noInvocations = { observed: 0, succeeded: 0, failed: 0, cancelled: 0, unobserved: 0, observedApplicationRetries: 0,
  observedSuccessRate: null, truncatedOperationCount: 0, lastObservedAt: null };
const noTokens = { tokens: null, knownInvocations: 0, coverageRate: null };

export function summary(params, empty = false) {
  const meta = context(params);
  const filtered = empty || !meta.window.effective || params.get("provider") === "unresolved" || params.get("operationType") === "answer_evaluation" ||
    (params.has("provider") && params.get("provider") !== "gemini");
  const operations = filtered ? noOperations : { recorded: 2, succeeded: 1, failed: 1, cancelled: 0, inProgress: 0, incomplete: 0, successRate: 0.5 };
  const duration = filtered ? noDuration : { sampleCount: 2, averageMs: 750, p50Ms: 0, p95Ms: 1500 };
  const invocations = filtered ? noInvocations : { ...noInvocations, observed: 2, succeeded: 1, failed: 1,
    observedApplicationRetries: 1, observedSuccessRate: 0.5, truncatedOperationCount: 1, lastObservedAt: meta.window.requested.from };
  const usage = filtered ? { input: noTokens, output: noTokens, total: noTokens } : {
    input: { tokens: 0, knownInvocations: 1, coverageRate: 0.5 },
    output: { tokens: null, knownInvocations: 0, coverageRate: 0 },
    total: { tokens: null, knownInvocations: 1, coverageRate: 0.5 },
  };
  const types = ["question_generation", "answer_evaluation"].filter((type) => !params.has("operationType") || type === params.get("operationType"));
  const providers = ["gemini", "openai", "groq"].filter((provider) => !params.has("provider") || provider === params.get("provider"));
  return success({ ...meta, operations, duration, invocations, usage, byOperationType: types.map((operationType) =>
    ({ operationType, operations: operationType === "question_generation" ? operations : noOperations,
      duration: operationType === "question_generation" ? duration : noDuration })),
  byProvider: providers.map((provider) => ({ provider, invocations: provider === "gemini" ? invocations : noInvocations,
    usage: provider === "gemini" ? usage : { input: noTokens, output: noTokens, total: noTokens } })),
  operationErrors: filtered ? [] : [{ stage: "output_validation", category: "local_validation", count: 1 }],
  providerErrors: filtered ? [] : [{ provider: "gemini", category: "provider_unavailable", count: 1 }] });
}

export function operation(patch = {}) {
  const startedAt = new Date(Date.now() - day).toISOString();
  return { id: operationId, schemaVersion: 1, operationType: "question_generation", trigger: "generate", startedAt,
    completedAt: startedAt, durationMs: 0, outcome: "failed", terminalStage: "output_validation", errorCategory: "local_validation",
    cancellationReason: null, httpStatus: 502, persistenceOutcome: null, provider: "gemini", configuredModel: null,
    invocationCapture: "truncated", observedInvocationCount: 2, observedApplicationRetryCount: 1, ...patch };
}

export function detail(row = operation()) {
  const invocation = { invocationOrdinal: 1, batchOrdinal: null, applicationRetryOrdinal: 0, provider: row.provider, configuredModel: null,
    startedAt: row.startedAt, durationMs: 0, outcome: "failed", errorCategory: "provider_unavailable", upstreamHttpStatus: 503,
    inputTokens: null, outputTokens: null, totalTokens: null, usageAvailability: "unavailable", sdkRetryObservability: "single_transport_configured" };
  return success({ operation: { ...row, invocations: row.observedInvocationCount === 2 ? [
    invocation, { ...invocation, invocationOrdinal: 2, applicationRetryOrdinal: 1, outcome: "succeeded", errorCategory: null,
      upstreamHttpStatus: null, inputTokens: 0, usageAvailability: "partial" },
  ] : [] } });
}

export function historyPage(params, rows, totalRecords = rows.length) {
  const page = Number(params.get("page") ?? 1);
  const limit = Number(params.get("limit") ?? 25);
  return success({ ...context(params), operations: rows, pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) } });
}

export function mockMonitoring(respond, role = "admin") {
  const requests = [];
  const actor = { id: "a".repeat(24), name: "Operator", email: "admin@example.test", role };
  localStorage.setItem("token", "synthetic-monitoring-session");
  vi.stubGlobal("fetch", vi.fn(async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/api/health") return json({ message: "OK" });
    if (pathname === "/api/auth/profile") return json({ success: true, user: actor });
    if (pathname === "/api/admin/me") return role === "admin" ? success({ userId: actor.id, role }) : json({}, 403);
    const path = pathname.slice(4);
    if (!path.startsWith(root + "/") || options.method !== "GET") throw new Error("Unexpected request.");
    const request = { path, params: searchParams, signal: options.signal };
    requests.push(request);
    return respond(request);
  }));
  return requests;
}
