import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App.jsx";
import {
  attempt, detail, interview, interviewId, json, otherInterviewId, ownerId, page, question, success,
} from "../test/adminInterviewFixtures.js";

const api = "http://localhost:5000/api";
const root = "/admin/interviews";
const bearer = "synthetic-interview-administrator";
const replacement = "synthetic-interview-replacement";
const administrator = { id: "a".repeat(24), name: "Operator", email: "operator@example.test", role: "admin" };
const listingRow = { ...interview, attemptCount: 3 };
const detailPath = (id = interviewId) => `${root}/${id}`;
const button = (name) => screen.getByRole("button", { name, exact: true });
const nav = (name) => within(screen.getByRole("navigation", { name, exact: true }));
const edit = (name, value) => fireEvent.change(screen.getByLabelText(name, { exact: true }), { target: { value } });
const waitForCall = (section, count = 1) => waitFor(() => expect(requests.filter((req) => req.section === section)).toHaveLength(count));
const query = (req) => Object.fromEntries(req.params);

let requests, unexpected, respond, role;

function listing(req, rows = [listingRow], totalRecords = 52) {
  return success(page("interviews", rows, { ...readPage(req), totalRecords }));
}

function readPage(req) {
  return { page: Number(req.params.get("page")), limit: Number(req.params.get("limit")) };
}

function defaults(req) {
  if (req.section === "listing") return listing(req);
  if (req.section === "overview") return success({ ...detail, interview: { ...detail.interview, id: req.id } });
  if (req.section === "questions") return success(page("questions", [{ ...question, questionText: `Question page ${readPage(req).page}` }],
    { ...readPage(req), totalRecords: 32 }));
  return success(page("attempts", [attempt], { ...readPage(req), totalRecords: 32 }));
}

function visit(path) {
  window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

beforeEach(() => {
  requests = [];
  unexpected = [];
  respond = defaults;
  role = "admin";
  localStorage.setItem("token", bearer);
  window.history.replaceState({}, "", root);
  vi.stubGlobal("fetch", vi.fn(async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    const authorization = new Headers(options.headers).get("Authorization");
    if (url === `${api}/health`) return json({ message: "Backend is available" });
    if (url === `${api}/auth/profile`) return json({ success: true, user: { ...administrator, role } });
    if (url === `${api}/admin/me`) return role === "admin"
      ? success({ userId: administrator.id, role }) : json({ success: false }, 403);
    const match = /^\/api\/admin\/interviews(?:\/([^/]+)(?:\/(questions|attempts))?)?$/.exec(pathname);
    if (match && options.method === "GET") {
      const request = { section: match[2] ?? (match[1] ? "overview" : "listing"), id: match[1], params: searchParams,
        authorization, signal: options.signal, method: options.method };
      requests.push(request);
      return respond(request);
    }
    if (pathname === `/api/admin/users/${ownerId}` || pathname === `/api/admin/users/${ownerId}/interviews`) {
      return json({ success: false }, 404);
    }
    unexpected.push({ pathname, method: options.method });
    throw new Error("Unplanned request");
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
  expect(unexpected).toEqual([]);
});

it("loads once in Strict Mode, displays safe missing values, and supports same-query refresh and retry", async () => {
  const first = Promise.withResolvers();
  const legacy = { ...listingRow, id: otherInterviewId, title: null, owner: null, createdAt: null, category: null, difficulty: null };
  respond = () => first.promise;
  render(<StrictMode><App /></StrictMode>);
  expect(await screen.findByText("Loading interviews…")).toBeVisible();
  await waitForCall("listing");
  expect(query(requests[0])).toEqual({ page: "1", limit: "25", sortBy: "createdAt", sortOrder: "desc" });
  await act(async () => first.resolve(listing(requests[0], [listingRow, legacy])));
  expect(await screen.findByText("Owner unavailable")).toBeVisible();
  expect(screen.getByText("Title unavailable")).toBeVisible();
  expect(screen.getByText("Suspended")).toBeVisible();
  expect(requests).toHaveLength(1);
  respond = () => json({ message: "private failure" }, 503);
  fireEvent.click(button("Refresh interviews"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Showing previously loaded results");
  expect(screen.getByText(interview.title)).toBeVisible();
  expect(screen.queryByText("private failure")).toBeNull();
  respond = (req) => listing(req, [], 0);
  fireEvent.click(button("Retry interviews"));
  expect(await screen.findByText("No interviews are available.")).toBeVisible();
  expect(screen.queryByText(interview.title)).toBeNull();
});

it("debounces combined filters, restores the page via an opaque key, and clears filters", async () => {
  render(<App />);
  await screen.findByText(interview.title);
  vi.useFakeTimers();
  edit("Search interview titles", " [QA]&x ");
  edit("Category (exact match)", " Technical ");
  await act(async () => vi.advanceTimersByTimeAsync(399));
  expect(requests.filter(({ section }) => section === "listing")).toHaveLength(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  vi.useRealTimers();
  await screen.findByText(interview.title);
  edit("Difficulty", "Advanced");
  await screen.findByText(interview.title);
  edit("Practice status", "completed");
  await screen.findByText(interview.title);
  fireEvent.click(button("Interview title"));
  await screen.findByText(interview.title);
  edit("Interviews per page", "10");
  await screen.findByText(interview.title);
  fireEvent.click(nav("Interview pagination").getByRole("button", { name: "Next" }));
  await screen.findByText(interview.title);
  const expected = { search: "[QA]&x", category: "Technical", difficulty: "Advanced",
    practiceStatus: "completed", sortBy: "title", sortOrder: "asc", page: "2", limit: "10" };
  expect(query(requests.at(-1))).toEqual(expected);
  fireEvent.click(screen.getByRole("link", { name: `View Details for ${interview.title}` }));
  expect(await screen.findByRole("heading", { name: interview.title })).toBeVisible();
  expect(screen.getByRole("link", { name: "Interviews", exact: true })).toHaveAttribute("aria-current", "page");
  expect(window.location.search).toBe("");
  expect(window.history.state.usr).toEqual({ interviewReturnKey: expect.any(String) });
  expect(JSON.stringify(localStorage)).not.toContain("[QA]");
  expect(JSON.stringify(sessionStorage)).not.toContain("[QA]");
  fireEvent.click(screen.getByRole("link", { name: "Back to Interviews" }));
  await screen.findByText(interview.title);
  expect(query(requests.at(-1))).toEqual(expected);
  expect(screen.getByRole("searchbox")).toHaveValue("[QA]&x");
  fireEvent.click(button("Clear Filters"));
  await screen.findByText(interview.title);
  expect(query(requests.at(-1))).toEqual({ page: "1", limit: "10", sortBy: "title", sortOrder: "asc" });
});

it("uses safe defaults for direct details, displays zero and null values, and navigates to the owner", async () => {
  window.history.replaceState({}, "", detailPath());
  respond = (req) => req.section === "attempts" ? success(page("attempts", [
    attempt, { ...attempt, id: null, durationSeconds: 0, overallScore: null, performanceRating: null, completedAt: null },
    { ...attempt, id: "3".repeat(24), status: "in-progress", durationSeconds: 10, evaluationStatus: "not-requested",
      overallScore: null, performanceRating: null },
  ])) : defaults(req);
  render(<App />);
  expect(await screen.findByRole("heading", { name: interview.title })).toBeVisible();
  const history = await screen.findByRole("table", { name: "Attempt History" });
  expect(within(history).getByText("1h 1m 1s")).toBeVisible();
  expect(within(history).getByText("0s")).toBeVisible();
  expect(within(history).getByText("0 / 100")).toBeVisible();
  expect(within(history).getByText("Date unavailable")).toBeVisible();
  expect(within(history).getByRole("link", { name: "View Evaluation Details" }))
    .toHaveAttribute("href", "/admin/evaluations/" + attempt.id);
  expect(screen.getByRole("region", { name: "Evaluation Performance" })).toHaveTextContent("0 / 100");
  expect(screen.queryByRole("button", { name: /edit|delete|retry evaluation/i })).toBeNull();
  expect(requests.every(({ method }) => method === "GET")).toBe(true);
  fireEvent.click(screen.getByRole("link", { name: "Back to Interviews" }));
  await screen.findByText(interview.title);
  expect(query(requests.at(-1))).toEqual({ page: "1", limit: "25", sortBy: "createdAt", sortOrder: "desc" });
  fireEvent.click(screen.getByRole("link", { name: `View Details for ${interview.title}` }));
  const link = await screen.findByRole("link", { name: "View Owner Details" });
  expect(link).toHaveAttribute("href", `/admin/users/${ownerId}`);
  fireEvent.click(link);
  expect(await screen.findByRole("heading", { name: "User Not Found" })).toBeVisible();
});

it("keeps child pagination and refresh independent and discards stale late responses", async () => {
  window.history.replaceState({}, "", detailPath());
  const obsolete = Promise.withResolvers();
  respond = (req) => req.section === "questions" && readPage(req).limit === 25 ? obsolete.promise : defaults(req);
  render(<App />);
  await waitForCall("questions");
  await screen.findByRole("table", { name: "Attempt History" });
  const prior = requests.find(({ section }) => section === "questions");
  edit("Questions per page", "10");
  await screen.findByText("Question page 1");
  expect(prior.signal.aborted).toBe(true);
  await act(async () => obsolete.resolve(json({}, 404)));
  expect(screen.queryByRole("heading", { name: "Interview Not Found" })).toBeNull();
  fireEvent.click(nav("Questions pagination").getByRole("button", { name: "Next" }));
  await screen.findByText("Question page 2");
  expect(requests.filter(({ section }) => section === "overview")).toHaveLength(1);
  expect(requests.filter(({ section }) => section === "attempts")).toHaveLength(1);
  fireEvent.click(nav("Attempt History pagination").getByRole("button", { name: "Next" }));
  await waitForCall("attempts", 2);
  expect(query(requests.at(-1))).toEqual({ page: "2", limit: "25" });
  expect(requests.filter(({ section }) => section === "questions")).toHaveLength(3);
  expect(screen.getByText("Question page 2")).toBeVisible();
});

it("handles an out-of-range listing page without altering the filters", async () => {
  render(<App />);
  await screen.findByText(interview.title);
  respond = (request) => readPage(request).page === 2 ? listing(request, [], 1) : listing(request, [listingRow], 1);
  fireEvent.click(nav("Interview pagination").getByRole("button", { name: "Next" }));
  expect(await screen.findByText("No interviews on this page.")).toBeVisible();
  expect(nav("Interview pagination").getByRole("button", { name: "Next" })).toBeDisabled();
  fireEvent.click(nav("Interview pagination").getByRole("button", { name: "First page" }));
  expect(await screen.findByText(interview.title)).toBeVisible();
});

it("keeps other sections visible during a child refresh failure and retries only that child", async () => {
  window.history.replaceState({}, "", detailPath());
  render(<App />);
  await screen.findByRole("heading", { name: interview.title });
  await screen.findByRole("table", { name: "Attempt History" });
  await screen.findByText("Question page 1");
  respond = (request) => request.section === "questions" ? json({}, 503) : defaults(request);
  fireEvent.click(button("Refresh questions"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not refresh questions. Showing previously loaded results.");
  expect(screen.getByText("Question page 1")).toBeVisible();
  expect(screen.getByRole("table", { name: "Attempt History" })).toBeVisible();
  respond = (request) => request.section === "questions" ? success(page("questions", [])) : defaults(request);
  fireEvent.click(button("Retry questions"));
  expect(await screen.findByText("No questions are available for this interview.")).toBeVisible();
  expect(requests.filter(({ section }) => section === "questions")).toHaveLength(3);
  expect(requests.filter(({ section }) => section === "attempts")).toHaveLength(1);
  expect(requests.filter(({ section }) => section === "overview")).toHaveLength(1);
});

it("clears protected sections on a current 404 and makes invalid routes safe", async () => {
  window.history.replaceState({}, "", detailPath());
  render(<App />);
  await screen.findByRole("heading", { name: interview.title });
  await screen.findByText("Question page 1");
  respond = (req) => req.section === "questions" ? json({}, 404) : defaults(req);
  fireEvent.click(button("Refresh questions"));
  expect(await screen.findByRole("heading", { name: "Interview Not Found" })).toBeVisible();
  expect(screen.queryByText("Question page 1")).toBeNull();
  expect(screen.queryByText(interview.title)).toBeNull();
  const count = requests.length;
  await act(async () => visit(`${root}/invalid`));
  expect(await screen.findByRole("heading", { name: "Invalid Interview ID" })).toBeVisible();
  expect(requests).toHaveLength(count);
});

it.each([[401, "Sign in to PrepX"], [403, "Access Denied"]])("preserves administrator boundary handling of %i", async (status, heading) => {
  window.history.replaceState({}, "", detailPath());
  render(<App />);
  await screen.findByText("Question page 1");
  respond = (req) => req.section === "attempts" ? json({}, status) : defaults(req);
  fireEvent.click(button("Refresh attempt history"));
  expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
  expect(screen.queryByText("Question page 1")).toBeNull();
});

it("aborts outgoing route and session requests and ignores their protected data", async () => {
  window.history.replaceState({}, "", detailPath());
  const pending = Promise.withResolvers();
  respond = (req) => req.authorization === `Bearer ${replacement}` ? defaults(req) : pending.promise;
  render(<App />);
  await waitForCall("overview");
  await act(async () => visit(detailPath(otherInterviewId)));
  await waitForCall("overview", 2);
  const original = requests.filter(({ id }) => id === interviewId);
  expect(original.every(({ signal }) => signal.aborted)).toBe(true);
  const oldSession = requests.filter(({ id }) => id === otherInterviewId);
  await act(async () => {
    localStorage.setItem("token", replacement);
    window.dispatchEvent(new StorageEvent("storage", { key: "token", oldValue: bearer, newValue: replacement, storageArea: localStorage }));
  });
  await screen.findByRole("heading", { name: interview.title });
  expect(oldSession.every(({ signal }) => signal.aborted)).toBe(true);
  await act(async () => pending.resolve(json({}, 404)));
  expect(screen.queryByText("Interview Not Found")).toBeNull();
  expect(screen.getByRole("heading", { name: interview.title })).toBeVisible();
  fireEvent.click(button("Log out"));
  expect(await screen.findByRole("heading", { name: "Sign in to PrepX" })).toBeVisible();
  expect(screen.queryByText(interview.title)).toBeNull();
});

it("keeps interview reads behind current administrator authorization", async () => {
  role = "user";
  window.history.replaceState({}, "", detailPath());
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeVisible();
  expect(requests).toHaveLength(0);
});
