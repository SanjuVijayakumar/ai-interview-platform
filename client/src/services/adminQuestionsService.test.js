import { expect, it, vi } from "vitest";
import { getAdminQuestionDetails, getAdminQuestions } from "./adminQuestionsService.js";
import { registerAdministratorCapability } from "./adminReadCapability.js";
import { interviewId, json, page, question, success } from "../test/adminInterviewFixtures.js";

const root = "http://localhost:5000/api/admin/questions";
const row = { ...question, order: 0, owner: null, interview: null };

function transport(response) {
  const capability = { fetch: vi.fn().mockResolvedValue(response), isCurrent: vi.fn(() => true) };
  registerAdministratorCapability(capability);
  return capability;
}

it("uses the exact GET paths, preserves zero and nullable fields, and forwards the signal", async () => {
  const { signal } = new AbortController();
  const data = page("questions", [row], { page: 2, limit: 10, totalRecords: 11 });
  const capability = transport(success(data));
  await expect(getAdminQuestions({ page: 2, limit: 10, search: " [QA]&x ", category: " Technical ",
    interviewId: interviewId.toUpperCase(), difficulty: "Advanced", sortBy: "questionText", sortOrder: "asc", capability, signal,
  })).resolves.toEqual(data);
  expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(
    root + "?page=2&limit=10&search=%5BQA%5D%26x&category=Technical&difficulty=Advanced&interviewId=" + interviewId +
      "&sortBy=questionText&sortOrder=asc", { method: "GET", signal },
  );
  capability.fetch.mockResolvedValueOnce(success({ question: row }));
  await expect(getAdminQuestionDetails(row.id, { capability, signal })).resolves.toEqual({ question: row });
  expect(capability.fetch).toHaveBeenLastCalledWith(root + "/" + row.id, { method: "GET", signal });
});

it("requires a current administrator capability and validates request inputs before transport", async () => {
  await expect(getAdminQuestions()).rejects.toMatchObject({ category: "missing-capability" });
  const personal = { fetch: vi.fn(), isCurrent: () => true };
  await expect(getAdminQuestions({ capability: personal })).rejects.toMatchObject({ category: "invalid-capability" });
  expect(personal.fetch).not.toHaveBeenCalled();
  const capability = transport();
  for (const input of [{ page: 102, limit: 100 }, { limit: 0 }, { search: "x\n" }, { category: "" },
    { interviewId: "bad" }, { sortBy: "owner" }, { sortOrder: "ascending" }, { difficulty: "advanced" }, { extra: "value" }]) {
    await expect(getAdminQuestions({ ...input, capability })).rejects.toMatchObject({ category: "invalid-request-options" });
  }
  await expect(getAdminQuestionDetails(row.id + "\n", { capability })).rejects.toMatchObject({ category: "invalid-request-options" });
  await expect(getAdminQuestionDetails(row.id, { capability, page: 1 })).rejects.toMatchObject({ category: "invalid-request-options" });
  capability.isCurrent.mockReturnValue(false);
  await expect(getAdminQuestions({ capability })).rejects.toMatchObject({ category: "stale-session" });
  expect(capability.fetch).not.toHaveBeenCalled();
});

it("cancels aborted requests and discards stale responses without retry", async () => {
  const controller = new AbortController();
  const capability = transport();
  capability.fetch.mockImplementationOnce(async () => {
    controller.abort();
    return success({ question: row });
  });
  await expect(getAdminQuestionDetails(row.id, { capability, signal: controller.signal })).rejects.toMatchObject({ category: "cancelled" });
  capability.fetch.mockImplementationOnce(async () => {
    capability.isCurrent.mockReturnValue(false);
    return success({ question: row });
  });
  await expect(getAdminQuestionDetails(row.id, { capability })).rejects.toMatchObject({ category: "stale-session" });
  expect(capability.fetch).toHaveBeenCalledTimes(2);
});

it.each([
  { ...row, expectedAnswer: "private" },
  { ...row, source: "AI" },
  { ...row, questionText: [] },
  { ...row, id: null },
  { ...row, order: -1 },
  { ...row, createdAt: "2026-01-02" },
  { ...row, owner: { id: interviewId, name: null, email: null, accountStatus: "active" } },
  { ...row, interview: { id: "bad", title: null, category: null, difficulty: null, createdAt: null } },
])("rejects malformed question rows in listing and details", async (invalid) => {
  const capability = transport(success(page("questions", [invalid])));
  await expect(getAdminQuestions({ capability })).rejects.toMatchObject({ category: "malformed-response" });
  capability.fetch.mockResolvedValueOnce(success({ question: invalid }));
  await expect(getAdminQuestionDetails(row.id, { capability })).rejects.toMatchObject({ category: "malformed-response" });
});

it("rejects invalid paging and envelopes and keeps HTTP error bodies private", async () => {
  const capability = transport();
  for (const response of [
    success(page("questions", [], { totalRecords: 1 })),
    success(page("questions", [row, row])),
    success({ ...page("questions", [row]), metadata: {} }),
    json({ success: true, data: page("questions", []), debug: true }),
  ]) {
    capability.fetch.mockResolvedValueOnce(response);
    await expect(getAdminQuestions({ capability })).rejects.toMatchObject({ category: "malformed-response" });
  }
  capability.fetch.mockResolvedValueOnce(json({ message: "private" }, 404));
  const error = await getAdminQuestionDetails(row.id, { capability }).catch((failure) => failure);
  expect(error).toMatchObject({ category: "http-error", status: 404 });
  expect(error).not.toHaveProperty("data");
  expect(error.message).not.toContain("private");
});
