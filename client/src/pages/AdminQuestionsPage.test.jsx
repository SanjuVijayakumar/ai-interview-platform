import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App.jsx";
import { interview, interviewId, json, ownerId, page, question, success } from "../test/adminInterviewFixtures.js";

const root = "/admin/questions";
const bearer = "synthetic-question-admin";
const nextBearer = "synthetic-question-replacement";
const actor = { id: "a".repeat(24), name: "Operator", email: "admin@example.test", role: "admin" };
const longText = "Explain [QA] " + "LongQuestionText".repeat(45);
const associated = { id: interviewId, title: interview.title, category: interview.category,
  difficulty: interview.difficulty, createdAt: interview.createdAt };
const row = { ...question, questionText: longText, order: 0, interview: associated, owner: interview.owner };
const orphan = { ...question, id: "f".repeat(24), questionText: "Orphan question", interview: null, owner: null };

let requests, unexpected, respond, role;
const button = (name) => screen.getByRole("button", { name, exact: true });
const edit = (label, value) => fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
const details = (data = row) => success({ question: data });

function listing({ params }, rows = [row], totalRecords = rows.length) {
  return success(page("questions", rows, { page: Number(params.get("page")), limit: Number(params.get("limit")), totalRecords }));
}

beforeEach(() => {
  requests = [];
  unexpected = [];
  role = "admin";
  respond = (request) => request.path === root ? listing(request) : details();
  localStorage.setItem("token", bearer);
  window.history.replaceState({}, "", root);
  vi.stubGlobal("fetch", vi.fn(async (url, options = {}) => {
    const { pathname, searchParams } = new URL(url);
    const authorization = new Headers(options.headers).get("Authorization");
    const user = { ...actor, id: authorization === "Bearer " + nextBearer ? "b".repeat(24) : actor.id, role };
    if (pathname === "/api/health") return json({ message: "OK" });
    if (pathname === "/api/auth/profile") return json({ success: true, user });
    if (pathname === "/api/admin/me") return role === "admin" ? success({ userId: user.id, role }) : json({}, 403);
    const path = pathname.slice(4);
    if (pathname.startsWith("/api") && (path === root || path.startsWith(root + "/")) && options.method === "GET") {
      const request = { path, params: searchParams, signal: options.signal, authorization };
      requests.push(request);
      return respond(request);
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

it("announces initial load, refresh and retry, then renders an empty listing", async () => {
  const initial = Promise.withResolvers();
  respond = () => initial.promise;
  render(<StrictMode><App /></StrictMode>);
  expect(await screen.findByText("Loading questions…")).toBeVisible();
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => initial.resolve(listing(requests[0], [row, orphan])));
  expect(await screen.findByText(longText)).toBeVisible();
  expect(screen.getByText("0")).toBeVisible();
  expect(screen.getByText("Interview unavailable")).toBeVisible();
  expect(screen.getByText("Owner unavailable")).toBeVisible();
  const refresh = Promise.withResolvers();
  respond = () => refresh.promise;
  fireEvent.click(button("Refresh questions"));
  expect(await screen.findByText("Refreshing questions…")).toBeVisible();
  expect(screen.getByText(longText)).toBeVisible();
  await act(async () => refresh.resolve(json({ message: "private" }, 503)));
  expect(await screen.findByRole("alert")).toHaveTextContent("Showing previously loaded results");
  expect(screen.queryByText("private")).toBeNull();
  respond = (request) => listing(request, [], 0);
  fireEvent.click(button("Retry questions"));
  expect(await screen.findByText("No questions are available.")).toBeVisible();
  expect(screen.queryByText(longText)).toBeNull();
});

it("filters, sorts and pages through the API, then restores the listing using an opaque key", async () => {
  respond = (request) => {
    if (request.path !== root) return details();
    const limit = Number(request.params.get("limit"));
    const current = Number(request.params.get("page"));
    const total = 26;
    const length = Math.min(limit, total - (current - 1) * limit);
    return listing(request, Array.from({ length }, (_, i) => i === 0 ? row : {
      ...row, id: (i + 30).toString(16).padStart(24, "0"), questionText: "Another question " + i,
    }), total);
  };
  render(<App />);
  await screen.findByText(longText);
  vi.useFakeTimers();
  edit("Search question text", " [QA] ");
  edit("Category (exact match)", " Technical ");
  edit("Interview ID", interviewId.toUpperCase());
  await act(async () => vi.advanceTimersByTimeAsync(399));
  expect(requests).toHaveLength(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  vi.useRealTimers();
  await screen.findByText(longText);
  edit("Difficulty", "Advanced");
  await screen.findByText(longText);
  fireEvent.click(button("Question"));
  await screen.findByText(longText);
  edit("Questions per page", "10");
  await screen.findByText(longText);
  fireEvent.click(within(screen.getByRole("navigation", { name: "Question pagination" })).getByRole("button", { name: "Next" }));
  await screen.findByText(longText);
  const expected = { page: "2", limit: "10", search: "[QA]", category: "Technical", difficulty: "Advanced",
    interviewId, sortBy: "questionText", sortOrder: "asc" };
  expect(Object.fromEntries(requests.at(-1).params)).toEqual(expected);
  const listingRow = screen.getByText(longText).closest("tr");
  fireEvent.click(within(listingRow).getByRole("link", { name: "View Details" }));
  expect(await screen.findByRole("heading", { name: "Question Details", level: 1 })).toBeVisible();
  expect(await screen.findByText(longText)).toBeVisible();
  expect(screen.getByRole("link", { name: "Questions", exact: true })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "View Interview Details" })).toHaveAttribute("href", "/admin/interviews/" + interviewId);
  expect(screen.getByRole("link", { name: "View Owner Details" })).toHaveAttribute("href", "/admin/users/" + ownerId);
  expect(screen.queryByRole("button", { name: /create|delete|edit/i })).toBeNull();
  expect(location.search).toBe("");
  expect(JSON.stringify(history.state)).not.toContain("[QA]");
  expect(JSON.stringify(localStorage)).not.toContain("[QA]");
  fireEvent.click(screen.getByRole("link", { name: "Back to Questions" }));
  await screen.findByText(longText);
  expect(Object.fromEntries(requests.at(-1).params)).toEqual(expected);
  expect(screen.getByRole("searchbox")).toHaveValue("[QA]");
  fireEvent.click(button("Clear Filters"));
  await screen.findByText(longText);
  expect(Object.fromEntries(requests.at(-1).params)).toEqual({ page: "1", limit: "10", sortBy: "questionText", sortOrder: "asc" });
  expect(screen.getByRole("searchbox")).toHaveValue("");
});

it("handles direct details with missing associations and discards old data on a current 404", async () => {
  history.replaceState({}, "", root + "/" + orphan.id);
  respond = () => details(orphan);
  render(<App />);
  expect(await screen.findByText(orphan.questionText)).toBeVisible();
  expect(screen.getByText("Interview unavailable")).toBeVisible();
  expect(screen.getByText("Owner unavailable")).toBeVisible();
  expect(screen.queryByRole("link", { name: /View (Interview|Owner) Details/ })).toBeNull();
  respond = () => json({}, 404);
  fireEvent.click(button("Refresh question"));
  expect(await screen.findByRole("heading", { name: "Question Not Found" })).toBeVisible();
  expect(screen.queryByText(orphan.questionText)).toBeNull();
  respond = (request) => listing(request, [], 0);
  fireEvent.click(screen.getByRole("link", { name: "Back to Questions" }));
  expect(await screen.findByText("No questions are available.")).toBeVisible();
  expect(screen.getByRole("searchbox")).toHaveValue("");
});

it("rejects malformed IDs and shows a retry for an allowlist violation", async () => {
  history.replaceState({}, "", root + "/bad");
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Invalid Question ID" })).toBeVisible();
  expect(requests).toHaveLength(0);
  respond = (request) => listing(request, [{ ...row, expectedAnswer: "Sensitive field" }]);
  fireEvent.click(screen.getByRole("link", { name: "Back to Questions" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load questions.");
  expect(button("Retry questions")).toBeVisible();
  expect(screen.queryByText("Sensitive field")).toBeNull();
  expect(screen.queryByText(longText)).toBeNull();
});

it("aborts an obsolete request on session replacement and ignores its late response", async () => {
  const previous = Promise.withResolvers();
  respond = (request) => request.authorization === "Bearer " + bearer ? previous.promise : listing(request, [orphan]);
  render(<App />);
  await waitFor(() => expect(requests).toHaveLength(1));
  const originalSignal = requests[0].signal;
  await act(async () => {
    localStorage.setItem("token", nextBearer);
    window.dispatchEvent(new StorageEvent("storage", { key: "token", oldValue: bearer, newValue: nextBearer, storageArea: localStorage }));
  });
  expect(await screen.findByText(orphan.questionText)).toBeVisible();
  expect(originalSignal.aborted).toBe(true);
  await act(async () => previous.resolve(listing(requests[0])));
  expect(screen.queryByText(longText)).toBeNull();
  expect(requests.map(({ authorization }) => authorization)).toEqual(["Bearer " + bearer, "Bearer " + nextBearer]);
});

it("cancels an obsolete listing when filters change and waits for a valid interview ID", async () => {
  const previous = Promise.withResolvers();
  respond = (request) => requests.length === 1 ? previous.promise : listing(request, [orphan]);
  render(<App />);
  await waitFor(() => expect(requests).toHaveLength(1));
  vi.useFakeTimers();
  edit("Interview ID", "bad");
  edit("Search question text", "Orphan");
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(screen.getByRole("alert")).toHaveTextContent("Enter a 24-character hexadecimal interview ID.");
  expect(requests[0].signal.aborted).toBe(true);
  expect(requests).toHaveLength(1);
  edit("Interview ID", interviewId);
  await act(async () => vi.advanceTimersByTimeAsync(400));
  vi.useRealTimers();
  expect(await screen.findByText(orphan.questionText)).toBeVisible();
  expect(requests).toHaveLength(2);
  expect(requests[1].params.get("interviewId")).toBe(interviewId);
  await act(async () => previous.resolve(listing(requests[0])));
  expect(screen.queryByText(longText)).toBeNull();
});

it.each([[401, "Sign in to PrepX"], [403, "Access Denied"]])("clears loaded details on administrator HTTP %i", async (status, heading) => {
  history.replaceState({}, "", root + "/" + row.id);
  render(<App />);
  expect(await screen.findByText(longText)).toBeVisible();
  respond = () => json({}, status);
  fireEvent.click(button("Refresh question"));
  expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
  expect(screen.queryByText(longText)).toBeNull();
  expect(requests).toHaveLength(2);
});
