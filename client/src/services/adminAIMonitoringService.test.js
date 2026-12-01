import { expect, it, vi } from "vitest";
import { registerAdministratorCapability } from "./adminReadCapability.js";
import { getAdminAIMonitoringSummary as summary, getAdminAIMonitoringOperations as history,
  getAdminAIMonitoringOperationDetails as detail } from "./adminAIMonitoringService.js";

const root = "http://localhost:5000/api/admin/ai-monitoring";
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const generatedAt = "2026-10-08T12:00:00.000Z";
const startedAt = "2026-10-07T12:00:00.000Z";
const range = { from: "2026-10-01T12:00:00.000Z", to: generatedAt };
const coverage = { generatedAt, collectionStartedAt: null, retentionDays: 90, mode: "best_effort", sdkRetryCoverage: "partial" };
const context = (requested = range, effective = requested) => ({ coverage, window: { requested, effective } });
const empty = { recorded: 0, succeeded: 0, failed: 0, cancelled: 0, incomplete: 0, inProgress: 0, successRate: null };
const duration = { sampleCount: 0, averageMs: null, p50Ms: null, p95Ms: null };
const invocations = { observed: 0, succeeded: 0, failed: 0, cancelled: 0, unobserved: 0, observedApplicationRetries: 0,
  truncatedOperationCount: 0, lastObservedAt: null, observedSuccessRate: null };
const token = { tokens: null, knownInvocations: 0, coverageRate: null };
const usage = { input: token, output: token, total: token };
const metrics = { ...context(), operations: empty, duration, invocations, usage,
  byOperationType: ["question_generation", "answer_evaluation"].map((operationType) => ({ operationType, operations: empty, duration })),
  byProvider: ["gemini", "openai", "groq"].map((provider) => ({ provider, invocations, usage })),
  operationErrors: [], providerErrors: [] };
const row = { id, schemaVersion: 1, operationType: "answer_evaluation", trigger: "explicit_retry", startedAt,
  completedAt: startedAt, durationMs: 0, outcome: "failed", terminalStage: "result_settlement", errorCategory: "persistence_failure",
  cancellationReason: null, httpStatus: 500, persistenceOutcome: "write_unconfirmed", provider: "openai", configuredModel: null,
  invocationCapture: "truncated", observedInvocationCount: 1, observedApplicationRetryCount: 0 };
const invocation = { invocationOrdinal: 1, batchOrdinal: 1, applicationRetryOrdinal: 0, provider: "openai", configuredModel: null,
  startedAt, durationMs: 0, outcome: "succeeded", errorCategory: null, upstreamHttpStatus: 200, inputTokens: 0, outputTokens: null,
  totalTokens: null, usageAvailability: "partial", sdkRetryObservability: "unknown" };
const details = (patch = {}) => ({ operation: { ...row, invocations: [invocation], ...patch } });
const page = (operations = [row], current = 1, limit = 25, totalRecords = operations.length) => ({
  ...context(), operations, pagination: { page: current, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) },
});
const ok = (data, patch = {}) => Response.json({ success: true, data, ...patch });
function transport() {
  const capability = { fetch: vi.fn(), isCurrent: vi.fn(() => true) };
  registerAdministratorCapability(capability);
  return capability;
}

it("constructs fixed GET requests and forwards the AbortSignal", async () => {
  const capability = transport();
  const { signal } = new AbortController();
  const data = { ...metrics, byProvider: [metrics.byProvider[1]] };
  capability.fetch.mockResolvedValueOnce(ok(data)).mockResolvedValueOnce(ok(page([row], 2, 10, 11))).mockResolvedValueOnce(ok(details()));
  await expect(summary({ capability, signal, ...range, provider: "openai" })).resolves.toEqual(data);
  expect(capability.fetch).toHaveBeenNthCalledWith(1, root + "/summary?from=2026-10-01T12%3A00%3A00.000Z&to=2026-10-08T12%3A00%3A00.000Z&provider=openai",
    { method: "GET", signal });
  await expect(history({ capability, signal, page: 2, limit: 10, operationType: "answer_evaluation", provider: "openai",
    outcome: "failed", terminalStage: "result_settlement", errorCategory: "persistence_failure" })).resolves.toEqual(page([row], 2, 10, 11));
  expect(capability.fetch).toHaveBeenNthCalledWith(2, root + "/operations?operationType=answer_evaluation&provider=openai&outcome=failed" +
    "&terminalStage=result_settlement&errorCategory=persistence_failure&page=2&limit=10", { method: "GET", signal });
  await expect(detail(id, { capability, signal })).resolves.toEqual(details());
  expect(capability.fetch).toHaveBeenNthCalledWith(3, root + "/operations/" + id, { method: "GET", signal });
});

it("validates capabilities and query input before transport", async () => {
  await expect(summary()).rejects.toMatchObject({ category: "missing-capability" });
  const fake = { fetch: vi.fn(), isCurrent: () => true };
  await expect(history({ capability: fake })).rejects.toMatchObject({ category: "invalid-capability" });
  expect(fake.fetch).not.toHaveBeenCalled();
  const capability = transport();
  for (const input of [{ page: 102, limit: 100 }, { limit: 101 }, { page: "1" }, { provider: null }, { provider: "Gemini" },
    { from: range.from }, { from: "2026-10-01", to: range.to }, { from: range.to, to: range.from },
    { from: "2026-09-01T12:00:00.000Z", to: range.to }, { outcome: "open" }, { terminalStage: "raw" },
    { errorCategory: "raw" }, { operationType: "raw" }, { path: "/admin/me" }]) {
    await expect(history({ capability, ...input })).rejects.toMatchObject({ category: "invalid-request-options" });
  }
  for (const operationId of [id.toUpperCase(), id + "\n", "invalid", "/summary", id.replace("-4", "-5")]) {
    await expect(detail(operationId, { capability })).rejects.toMatchObject({ category: "invalid-request-options" });
  }
  await expect(summary({ capability, limit: 1 })).rejects.toMatchObject({ category: "invalid-request-options" });
  capability.isCurrent.mockReturnValue(false);
  await expect(detail(id, { capability })).rejects.toMatchObject({ category: "stale-session" });
  expect(capability.fetch).not.toHaveBeenCalled();
});

it("preserves empty history, retention clipping, null and zero usage, and incomplete or truncated capture", async () => {
  const capability = transport();
  const past = { from: "2026-06-01T12:00:00.000Z", to: "2026-06-02T12:00:00.000Z" };
  const expired = { ...metrics, ...context(past, null), byProvider: [] };
  const pending = { ...row, outcome: "incomplete", completedAt: null, durationMs: null, terminalStage: null, errorCategory: null,
    httpStatus: null, persistenceOutcome: null, provider: null, invocationCapture: "pending", observedInvocationCount: null,
    observedApplicationRetryCount: null };
  const sample = { ...invocations, observed: 1, succeeded: 1, lastObservedAt: startedAt, observedSuccessRate: 1 };
  const partial = { input: { tokens: 0, knownInvocations: 1, coverageRate: 1 }, output: { ...token, coverageRate: 0 },
    total: { tokens: null, knownInvocations: 1, coverageRate: 1 } };
  const measured = { ...metrics, invocations: sample, usage: partial,
    byProvider: [{ provider: "openai", invocations: sample, usage: partial }] };
  capability.fetch.mockResolvedValueOnce(ok(metrics)).mockResolvedValueOnce(ok(expired)).mockResolvedValueOnce(ok(measured))
    .mockResolvedValueOnce(ok(page([pending]))).mockResolvedValueOnce(ok(page([], 2, 25, 1))).mockResolvedValueOnce(ok(details()));
  await expect(summary({ capability, provider: undefined })).resolves.toEqual(metrics);
  expect(capability.fetch.mock.calls[0][0]).toBe(root + "/summary");
  await expect(summary({ capability, provider: "unresolved", ...past })).resolves.toEqual(expired);
  await expect(summary({ capability, provider: "openai" })).resolves.toEqual(measured);
  await expect(history({ capability, outcome: "incomplete" })).resolves.toEqual(page([pending]));
  await expect(history({ capability, page: 2 })).resolves.toEqual(page([], 2, 25, 1));
  await expect(detail(id, { capability })).resolves.toEqual(details());
});

it("rejects malformed envelopes, summary breakdowns and page metadata", async () => {
  const capability = transport();
  for (const response of [ok(metrics, { extra: true }), ok(metrics, { success: false }), ok({ ...metrics, extra: true }),
    ok({ ...metrics, coverage: { ...coverage, generatedAt: "2026-10-08" } }),
    ok({ ...metrics, coverage: { ...coverage, sdkRetryCoverage: "complete" } }),
    ok({ ...metrics, byProvider: metrics.byProvider.toReversed() }), ok({ ...metrics, byOperationType: [] }),
    ok({ ...metrics, duration: { ...duration, p95Ms: 0 } }), ok({ ...metrics, operations: { ...empty, recorded: -1 } }),
    ok({ ...metrics, operationErrors: [{ stage: "configuration", category: "raw", count: 1 }] })]) {
    capability.fetch.mockResolvedValueOnce(response);
    await expect(summary({ capability })).rejects.toMatchObject({ category: "malformed-response" });
  }
  for (const data of [page([], 1, 25, 1), page([row, row]), page([{ ...row, invocations: [] }]),
    page([{ ...row, outcome: "open" }]), page([{ ...row, id: id.toUpperCase() }]), page([{ ...row, durationMs: -1 }]),
    { ...page(), pagination: { ...page().pagination, totalPages: 9 } }]) {
    capability.fetch.mockResolvedValueOnce(ok(data));
    await expect(history({ capability })).rejects.toMatchObject({ category: "malformed-response" });
  }
});

it("rejects unapproved detail fields and invalid invocation shapes", async () => {
  const capability = transport();
  for (const patch of [{ id: id.replace(/^a/, "b") }, { configuredModel: "GPT-OSS 20B" }, { prompt: "private" }, { httpStatus: 600 },
    { observedInvocationCount: 6, invocations: Array(6).fill(invocation) }, { invocations: [{ ...invocation, raw: true }] },
    { invocations: [{ ...invocation, startedAt: "2026-10-07" }] }, { invocations: [{ ...invocation, outputTokens: 0.1 }] },
    { invocations: [{ ...invocation, totalTokens: 1e10 }] }, { invocations: [{ ...invocation, usageAvailability: "reported" }] },
    { invocations: [{ ...invocation, sdkRetryObservability: "single_transport_configured" }] }]) {
    capability.fetch.mockResolvedValueOnce(ok(details(patch)));
    await expect(detail(id, { capability })).rejects.toMatchObject({ category: "malformed-response" });
  }
});

it("preserves authorization loss, safe HTTP failures and cancellation without retry", async () => {
  const capability = transport();
  for (const [status, category] of [[401, "unauthorized"], [403, "forbidden"]]) {
    capability.fetch.mockRejectedValueOnce({ status, category });
    await expect(detail(id, { capability })).rejects.toMatchObject({ status, category });
  }
  for (const status of [404, 500, 503]) {
    capability.fetch.mockResolvedValueOnce(Response.json({ success: false, message: "private" }, { status }));
    await expect(detail(id, { capability })).rejects.toMatchObject({ status, category: "http-error", message: "The authenticated request failed." });
  }
  const controller = new AbortController();
  capability.fetch.mockImplementationOnce(async () => { controller.abort(); return ok(metrics); });
  await expect(summary({ capability, signal: controller.signal })).rejects.toMatchObject({ category: "cancelled" });
  expect(capability.fetch).toHaveBeenCalledTimes(6);
});
