import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App.jsx";
import { evaluation, evaluationDetail, legacyEvaluation } from "../test/adminEvaluationFixtures.js";
import { interview, interviewId, json, ownerId, page, success } from "../test/adminInterviewFixtures.js";

const root = "/admin/evaluations";
const bearer = "synthetic-evaluation-administrator";
const replacement = "synthetic-evaluation-replacement";
const actor = { id: "a".repeat(24), name: "Operator", email: "admin@example.test", role: "admin" };
const button = (name) => screen.getByRole("button", { name, exact: true });
const edit = (label, value) => fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
const details = (row = evaluationDetail) => success({ evaluation: row });
const params = (request) => Object.fromEntries(request.params);
const listing = (request, rows = [evaluation], totalRecords = rows.length) => success(page("evaluations", rows, {
  page: Number(request.params.get("page")), limit: Number(request.params.get("limit")), totalRecords,
}));

let requests, unexpected, respond;
beforeEach(() => {
  requests = [];
  unexpected = [];
  respond = (request) => request.path === root ? listing(request) : details();
  localStorage.setItem("token", bearer);
  history.replaceState({}, "", root);
  vi.stubGlobal("fetch", vi.fn(async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    const authorization = new Headers(options.headers).get("Authorization");
    const user = authorization === "Bearer " + replacement ? { ...actor, id: "b".repeat(24) } : actor;
    if (pathname === "/api/health") return json({ message: "OK" });
    if (pathname === "/api/auth/profile") return json({ success: true, user });
    if (pathname === "/api/admin/me") return success({ userId: user.id, role: user.role });
    const path = pathname.slice(4);
    if (options.method === "GET" && (path === root || path.startsWith(root + "/"))) {
      const request = { path, params: searchParams, signal: options.signal, authorization };
      requests.push(request);
      return respond(request);
    }
    unexpected.push({ pathname, method: options.method });
    throw new Error("Unexpected request.");
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState({}, "", "/");
  expect(unexpected).toEqual([]);
});

it("loads all lifecycle states, distinguishes zero from unavailable, and handles refresh errors and retry", async () => {
  const initial = Promise.withResolvers();
  respond = () => initial.promise;
  render(<StrictMode><App /></StrictMode>);
  expect(await screen.findByText("Loading evaluations…")).toBeVisible();
  await waitFor(() => expect(requests).toHaveLength(1));
  const states = ["not-requested", "pending", "unknown"].map((evaluationStatus, index) => ({
    ...legacyEvaluation, id: String(index + 5).repeat(24), evaluationStatus, evaluationErrorCode: null,
  }));
  await act(async () => initial.resolve(listing(requests[0], [evaluation, legacyEvaluation, ...states])));
  expect(await screen.findByText("0 / 100")).toBeVisible();
  const table = within(screen.getByRole("table", { name: "Administrator evaluations" }));
  for (const state of ["Completed", "Failed", "Not requested", "Pending", "Unknown"]) {
    expect(table.getByText(state, { exact: true })).toBeVisible();
  }
  expect(table.getAllByText("Interview unavailable")).toHaveLength(4);
  expect(table.getAllByText("Owner unavailable")).toHaveLength(4);
  const refresh = Promise.withResolvers();
  respond = () => refresh.promise;
  fireEvent.click(button("Refresh evaluations"));
  expect(await screen.findByText("Refreshing evaluations…")).toBeVisible();
  expect(screen.getByText("0 / 100")).toBeVisible();
  await act(async () => refresh.resolve(json({ message: "private database detail" }, 503)));
  expect(await screen.findByRole("alert")).toHaveTextContent("Showing previously loaded results");
  expect(screen.queryByText("private database detail")).toBeNull();
  respond = (request) => listing(request, []);
  fireEvent.click(button("Retry evaluations"));
  expect(await screen.findByText("No evaluations are available.")).toBeVisible();
  expect(screen.queryByText("0 / 100")).toBeNull();
});

it("debounces search, validates filters, sorts and pages, and restores state with an opaque return key", async () => {
  respond = (request) => {
    if (request.path !== root) return details();
    const { page: current, limit } = params(request);
    const length = Math.min(Number(limit), 26 - (Number(current) - 1) * Number(limit));
    return listing(request, Array.from({ length }, (_, index) => index === 0 ? evaluation : {
      ...evaluation, id: (100 + index).toString(16).padStart(24, "0"), interview: { ...evaluation.interview, title: "Other [QA] " + index },
    }), 26);
  };
  render(<App />);
  await screen.findByText(interview.title);
  edit("Minimum score", "10");
  edit("Maximum score", "0");
  expect(screen.getByRole("alert")).toHaveTextContent("minimum at or below the maximum");
  expect(screen.queryByText(interview.title)).toBeNull();
  vi.useFakeTimers();
  edit("Search interview titles", " [QA] ");
  edit("Minimum score", "0");
  edit("Interview ID", interviewId.toUpperCase());
  edit("Owner ID", ownerId);
  edit("Evaluation status", "completed");
  edit("Performance rating", "needs-practice");
  edit("Sort by", "overallScore");
  edit("Sort order", "asc");
  await act(async () => vi.advanceTimersByTimeAsync(399));
  expect(requests).toHaveLength(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  vi.useRealTimers();
  await screen.findByText(interview.title);
  edit("Evaluations per page", "10");
  await screen.findByText(interview.title);
  fireEvent.click(within(screen.getByRole("navigation", { name: "Evaluation pagination" })).getByRole("button", { name: "Next" }));
  await screen.findByText(interview.title);
  const expected = { page: "2", limit: "10", search: "[QA]", evaluationStatus: "completed", performanceRating: "needs-practice",
    minScore: "0", maxScore: "0", interviewId, userId: ownerId, sortBy: "overallScore", sortOrder: "asc" };
  expect(params(requests.at(-1))).toEqual(expected);
  fireEvent.click(within(screen.getByText(interview.title).closest("tr")).getByRole("link", { name: "View Details" }));
  expect(await screen.findByRole("heading", { name: "Evaluation Details", level: 1 })).toBeVisible();
  expect(await screen.findByText("stored-model")).toBeVisible();
  expect(screen.getByText("30%")).toBeVisible();
  expect(screen.getByText("0s")).toBeVisible();
  expect(screen.getByRole("link", { name: "Evaluations", exact: true })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "View Interview Details" })).toHaveAttribute("href", "/admin/interviews/" + interviewId);
  expect(screen.getByRole("link", { name: "View Owner Details" })).toHaveAttribute("href", "/admin/users/" + ownerId);
  expect(screen.queryByRole("button", { name: /retry evaluation|edit score|delete evaluation/i })).toBeNull();
  expect(history.state.usr).toEqual({ evaluationReturnKey: expect.any(String) });
  expect(location.search).toBe("");
  expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain("[QA]");
  fireEvent.click(screen.getByRole("link", { name: "Back to Evaluations" }));
  await screen.findByText(interview.title);
  expect(params(requests.at(-1))).toEqual(expected);
  expect(screen.getByRole("searchbox")).toHaveValue("[QA]");
  fireEvent.click(button("Clear Filters"));
  await screen.findByText(interview.title);
  expect(params(requests.at(-1))).toEqual({ page: "1", limit: "10", sortBy: "overallScore", sortOrder: "asc" });
});

it("handles legacy details, safe failures, and a current 404 with a default return", async () => {
  const legacy = { ...evaluationDetail, ...legacyEvaluation, answeredCount: null, unansweredCount: null, rubricWeights: null,
    rubricVersion: null, evaluationPromptVersion: null };
  history.replaceState({}, "", root + "/" + legacy.id);
  respond = () => details(legacy);
  render(<App />);
  expect(await screen.findByText("Timed out")).toBeVisible();
  expect(screen.getByText("Interview unavailable")).toBeVisible();
  expect(screen.getByText("Owner unavailable")).toBeVisible();
  expect(screen.queryByRole("link", { name: /View (Interview|Owner) Details/ })).toBeNull();
  respond = () => json({}, 404);
  fireEvent.click(button("Refresh evaluation"));
  expect(await screen.findByRole("heading", { name: "Evaluation Not Found" })).toBeVisible();
  expect(screen.queryByText("Timed out")).toBeNull();
  respond = (request) => listing(request, []);
  fireEvent.click(screen.getByRole("link", { name: "Back to Evaluations" }));
  expect(await screen.findByText("No evaluations are available.")).toBeVisible();
  expect(params(requests.at(-1))).toEqual({ page: "1", limit: "25", sortBy: "completedAt", sortOrder: "desc" });
});

it("rejects a malformed route ID and suppresses private data when a response violates the contract", async () => {
  history.replaceState({}, "", root + "/bad");
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Invalid Evaluation ID" })).toBeVisible();
  expect(requests).toHaveLength(0);
  respond = (request) => listing(request, [{ ...evaluation, overallFeedback: "Private feedback" }]);
  fireEvent.click(screen.getByRole("link", { name: "Back to Evaluations" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load evaluations.");
  expect(screen.queryByText("Private feedback")).toBeNull();
});

it("aborts obsolete filters and clears session-bound results after session replacement", async () => {
  const initial = Promise.withResolvers();
  const filtered = Promise.withResolvers();
  respond = (request) => request.authorization === "Bearer " + replacement ? listing(request, [legacyEvaluation]) :
    requests.length === 1 ? initial.promise : filtered.promise;
  render(<App />);
  await waitFor(() => expect(requests).toHaveLength(1));
  edit("Owner ID", "bad");
  expect(screen.getByRole("alert")).toHaveTextContent("Enter a 24-character hexadecimal ID.");
  expect(requests[0].signal.aborted).toBe(true);
  edit("Owner ID", ownerId);
  await waitFor(() => expect(requests).toHaveLength(2));
  await act(async () => {
    localStorage.setItem("token", replacement);
    window.dispatchEvent(new StorageEvent("storage", { key: "token", oldValue: bearer, newValue: replacement, storageArea: localStorage }));
  });
  expect(await screen.findByText("Interview unavailable")).toBeVisible();
  expect(screen.getByLabelText("Owner ID")).toHaveValue("");
  expect(requests[1].signal.aborted).toBe(true);
  await act(async () => {
    initial.resolve(listing(requests[0]));
    filtered.resolve(listing(requests[1]));
  });
  expect(screen.queryByText(interview.title)).toBeNull();
});

it.each([[401, "Sign in to PrepX"], [403, "Access Denied"]])("clears private details on administrator HTTP %i", async (status, heading) => {
  history.replaceState({}, "", root + "/" + evaluation.id);
  render(<App />);
  expect(await screen.findByText("stored-model")).toBeVisible();
  respond = () => json({}, status);
  fireEvent.click(button("Refresh evaluation"));
  expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
  expect(screen.queryByText("stored-model")).toBeNull();
  expect(requests).toHaveLength(2);
});
