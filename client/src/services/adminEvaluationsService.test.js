import { expect, it, vi } from "vitest";
import { getAdminEvaluationDetails, getAdminEvaluations } from "./adminEvaluationsService.js";
import { registerAdministratorCapability } from "./adminReadCapability.js";
import { evaluation, evaluationDetail } from "../test/adminEvaluationFixtures.js";
import { interviewId, ownerId, page, success } from "../test/adminInterviewFixtures.js";

const root = "http://localhost:5000/api/admin/evaluations";
const listing = (rows = [evaluation], options) => success(page("evaluations", rows, options));
const details = (row = evaluationDetail) => success({ evaluation: row });
function transport() {
  const capability = { fetch: vi.fn(), isCurrent: vi.fn(() => true) };
  registerAdministratorCapability(capability);
  return capability;
}

it("uses the exact GET contracts and forwards cancellation", async () => {
  const capability = transport();
  const { signal } = new AbortController();
  const options = { page: 2, limit: 10, totalRecords: 11 };
  capability.fetch.mockResolvedValueOnce(listing([evaluation], options)).mockResolvedValueOnce(details());
  await expect(getAdminEvaluations({ capability, signal, page: 2, limit: 10, search: " [QA]&x ", evaluationStatus: "completed",
    performanceRating: "needs-practice", minScore: 0, maxScore: 1e-7, interviewId: interviewId.toUpperCase(),
    userId: ownerId.toUpperCase(), sortBy: "overallScore", sortOrder: "asc" })).resolves.toEqual(page("evaluations", [evaluation], options));
  expect(capability.fetch).toHaveBeenNthCalledWith(1, root + "?page=2&limit=10&search=%5BQA%5D%26x&evaluationStatus=completed" +
    "&performanceRating=needs-practice&minScore=0&maxScore=0.0000001&interviewId=" + interviewId + "&userId=" + ownerId +
    "&sortBy=overallScore&sortOrder=asc", { method: "GET", signal });
  await expect(getAdminEvaluationDetails(evaluation.id, { capability, signal })).resolves.toEqual({ evaluation: evaluationDetail });
  expect(capability.fetch).toHaveBeenNthCalledWith(2, root + "/" + evaluation.id, { method: "GET", signal });
});

it("rejects invalid, missing and stale authorization and malformed input before transport", async () => {
  await expect(getAdminEvaluations()).rejects.toMatchObject({ category: "missing-capability" });
  const personal = { fetch: vi.fn(), isCurrent: () => true };
  await expect(getAdminEvaluations({ capability: personal })).rejects.toMatchObject({ category: "invalid-capability" });
  expect(personal.fetch).not.toHaveBeenCalled();
  const capability = transport();
  for (const input of [{ page: 102, limit: 100 }, { search: "a\n" }, { minScore: -1 }, { maxScore: "100" },
    { maxScore: Infinity }, { minScore: 60, maxScore: 20 }, { evaluationStatus: "queued" }, { performanceRating: "poor" },
    { interviewId: "bad" }, { userId: ["bad"] }, { sortBy: "model" }, { sortOrder: "descending" }, { extra: true }]) {
    await expect(getAdminEvaluations({ capability, ...input })).rejects.toMatchObject({ category: "invalid-request-options" });
  }
  await expect(getAdminEvaluationDetails("bad", { capability })).rejects.toMatchObject({ category: "invalid-request-options" });
  await expect(getAdminEvaluationDetails(evaluation.id, { capability, page: 1 })).rejects.toMatchObject({ category: "invalid-request-options" });
  capability.isCurrent.mockReturnValue(false);
  await expect(getAdminEvaluationDetails(evaluation.id, { capability })).rejects.toMatchObject({ category: "stale-session" });
  expect(capability.fetch).not.toHaveBeenCalled();
});

it("rejects private fields, inconsistent scores and counts, unknown failure codes, and malformed envelopes", async () => {
  const capability = transport();
  for (const response of [
    listing([{ ...evaluation, answers: [] }]),
    listing([{ ...evaluation, overallScore: null }]),
    listing([{ ...evaluation, evaluationStatus: "pending" }]),
    listing([{ ...evaluation, evaluationStatus: "failed", overallScore: null, performanceRating: null, evaluationErrorCode: "raw-error" }]),
    listing([{ ...evaluation, evaluationCompletedAt: "2026-10-02" }]),
    listing([evaluation, evaluation]),
    listing([], { totalRecords: 1 }),
    success({ ...page("evaluations", []), debug: "private" }),
  ]) {
    capability.fetch.mockResolvedValueOnce(response);
    await expect(getAdminEvaluations({ capability })).rejects.toMatchObject({ category: "malformed-response" });
  }
  for (const patch of [{ answeredCount: null }, { unansweredCount: 3 }, { rubricWeights: { private: 1 } },
    { rubricWeights: { clarity: 0.5 } }, { evaluationProvider: "guessed" }, { overallFeedback: "private" }, { id: ownerId }]) {
    capability.fetch.mockResolvedValueOnce(details({ ...evaluationDetail, ...patch }));
    await expect(getAdminEvaluationDetails(evaluation.id, { capability })).rejects.toMatchObject({ category: "malformed-response" });
  }
});

it("ignores abandoned or stale responses without retries", async () => {
  const capability = transport();
  const controller = new AbortController();
  capability.fetch.mockImplementationOnce(async () => { controller.abort(); return listing(); });
  await expect(getAdminEvaluations({ capability, signal: controller.signal })).rejects.toMatchObject({ category: "cancelled" });
  capability.fetch.mockImplementationOnce(async () => { capability.isCurrent.mockReturnValue(false); return details(); });
  await expect(getAdminEvaluationDetails(evaluation.id, { capability })).rejects.toMatchObject({ category: "stale-session" });
  expect(capability.fetch).toHaveBeenCalledTimes(2);
});
