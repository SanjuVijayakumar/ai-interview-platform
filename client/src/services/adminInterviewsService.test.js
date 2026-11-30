import { expect, it, vi } from "vitest";
import {
  getAdminInterviewAttempts, getAdminInterviewDetails, getAdminInterviewQuestions, getAdminInterviews,
} from "./adminInterviewsService.js";
import { attempt, detail, interview, interviewId, json, page, question, success } from "../test/adminInterviewFixtures.js";

const root = "http://localhost:5000/api/admin/interviews";
const listingRow = { ...interview, attemptCount: 3 };
const transport = (response) => ({ isCurrent: vi.fn(() => true), fetch: vi.fn().mockResolvedValue(response) });

it("makes exact capability-bound GETs with literal filters, child pagination, and caller signals", async () => {
  const { signal } = new AbortController();
  const options = {
    page: 2, limit: 10, search: " [QA]&x ", category: " Technical ", difficulty: "Advanced",
    practiceStatus: "completed", sortBy: "title", sortOrder: "asc",
  };
  const data = page("interviews", [listingRow], { page: 2, limit: 10, totalRecords: 12 });
  const capability = transport(success(data));
  await expect(getAdminInterviews({ ...options, capability, signal })).resolves.toEqual(data);
  expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(
    `${root}?page=2&limit=10&search=%5BQA%5D%26x&category=Technical&difficulty=Advanced&practiceStatus=completed&sortBy=title&sortOrder=asc`,
    { method: "GET", signal },
  );
  for (const [read, suffix, query, result] of [
    [getAdminInterviewDetails, "", {}, detail],
    [getAdminInterviewQuestions, "/questions?page=3&limit=10", { page: 3, limit: 10 }, page("questions", [], { page: 3, limit: 10 })],
    [getAdminInterviewAttempts, "/attempts", {}, page("attempts", [attempt])],
  ]) {
    const cap = transport(success(result));
    await expect(read(interviewId.toUpperCase(), { ...query, capability: cap, signal })).resolves.toEqual(result);
    expect(cap.fetch).toHaveBeenCalledExactlyOnceWith(`${root}/${interviewId}${suffix}`, { method: "GET", signal });
  }
});

it.each([
  [getAdminInterviewDetails, `${interviewId}\n`], [getAdminInterviewQuestions, `${interviewId}/attempts`],
  [getAdminInterviewAttempts, "wrong"], [getAdminInterviews, { page: 102, limit: 100 }],
  [getAdminInterviews, { category: " " }], [getAdminInterviews, { search: "a\nb" }],
  [getAdminInterviews, { sortBy: "owner" }], [getAdminInterviews, { difficulty: "advanced" }],
  [getAdminInterviews, { practiceStatus: "unknown" }], [getAdminInterviews, { path: "/override" }],
])("rejects invalid route input before dispatch", async (read, input) => {
  const capability = transport();
  const promise = read === getAdminInterviews ? read({ ...input, capability }) : read(input, { capability });
  await expect(promise).rejects.toMatchObject({ category: "invalid-request-options" });
  expect(capability.fetch).not.toHaveBeenCalled();
});

it("preserves capability failures and cancels stale or aborted responses", async () => {
  await expect(getAdminInterviews()).rejects.toMatchObject({ category: "missing-capability" });
  await expect(getAdminInterviews({ capability: { fetch: vi.fn() } })).rejects.toMatchObject({ category: "invalid-capability" });
  const capability = transport(success(page("interviews", [])));
  capability.isCurrent.mockReturnValueOnce(false);
  await expect(getAdminInterviews({ capability })).rejects.toMatchObject({ category: "stale-session" });
  expect(capability.fetch).not.toHaveBeenCalled();
  capability.fetch.mockRejectedValueOnce({ category: "invalid-destination" });
  await expect(getAdminInterviews({ capability })).rejects.toMatchObject({ category: "invalid-destination" });
  const controller = new AbortController();
  capability.fetch.mockImplementationOnce(async () => {
    controller.abort();
    return success(page("interviews", []));
  });
  await expect(getAdminInterviews({ capability, signal: controller.signal })).rejects.toMatchObject({ category: "cancelled" });
  capability.fetch.mockImplementationOnce(async () => {
    capability.isCurrent.mockReturnValue(false);
    return success(page("interviews", []));
  });
  await expect(getAdminInterviews({ capability })).rejects.toMatchObject({ category: "stale-session" });
});

it.each([
  [getAdminInterviews, page("interviews", [{ ...listingRow, owner: { ...listingRow.owner, authVersion: 0 } }])],
  [getAdminInterviews, page("interviews", [{ ...listingRow, id: null }])],
  [getAdminInterviewDetails, { ...detail, attempts: { ...detail.attempts, total: 2 } }],
  [getAdminInterviewDetails, { ...detail, evaluations: { ...detail.evaluations, scoredAttempts: 0 } }],
  [getAdminInterviewDetails, { ...detail, interview: { ...interview, practiceStatus: "scheduled" } }],
  [getAdminInterviewQuestions, page("questions", [{ ...question, expectedAnswer: "private" }])],
  [getAdminInterviewAttempts, page("attempts", [{ ...attempt, answers: [] }])],
  [getAdminInterviewAttempts, page("attempts", [{ ...attempt, status: "in-progress" }])],
  [getAdminInterviewAttempts, page("attempts", [{ ...attempt, overallScore: null }])],
])("rejects non-allowlisted fields and inconsistent response values", async (read, data) => {
  const capability = transport(success(data));
  const promise = read === getAdminInterviews ? read({ capability }) : read(interviewId, { capability });
  await expect(promise).rejects.toMatchObject({ category: "malformed-response", status: 200 });
  expect(capability.fetch).toHaveBeenCalledTimes(1);
});

it("preserves null metadata, zero values, and generic error status without leaking bodies", async () => {
  const legacy = { ...attempt, id: null, startedAt: null, completedAt: null, durationSeconds: 0, totalQuestions: 0,
    status: "unknown", evaluationStatus: "unknown", overallScore: null, performanceRating: null };
  const response = page("attempts", [legacy, attempt]);
  const capability = transport(success(response));
  await expect(getAdminInterviewAttempts(interviewId, { capability })).resolves.toEqual(response);
  capability.fetch.mockResolvedValueOnce(json({ success: false, message: "private detail" }, 404));
  const error = await getAdminInterviewDetails(interviewId, { capability }).catch((caught) => caught);
  expect(error).toMatchObject({ category: "http-error", status: 404 });
  expect(error).not.toHaveProperty("data");
  expect(error.message).not.toContain("private");
});
