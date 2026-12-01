import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../App.jsx";
import { json, success } from "../test/adminInterviewFixtures.js";
import { button, detail, edit, historyPage, mockMonitoring, operation, operationId, root, summary } from "../test/adminMonitoringFixtures.js";
import { DEFAULT_HISTORY_FILTERS, restoreDashboardFilters, restoreHistoryFilters } from "./adminMonitoringNavigation.js";

const path = root + "/operations";
const detailsPath = path + "/" + operationId;
const mount = (url = path) => {
  history.replaceState({}, "", url);
  render(<StrictMode><App /></StrictMode>);
};
const link = (name) => screen.getByRole("link", { name, exact: true });
const pending = () => operation({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", outcome: "incomplete",
  invocationCapture: "pending", completedAt: null, durationMs: null, terminalStage: null, errorCategory: null, httpStatus: null,
  provider: null, observedInvocationCount: null, observedApplicationRetryCount: null });
const blank = () => operation({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", outcome: "succeeded",
  operationType: "answer_evaluation", trigger: "initial_claim", terminalStage: "result_settlement", persistenceOutcome: "completion_confirmed",
  errorCategory: null, httpStatus: 200, provider: null, invocationCapture: "complete", observedInvocationCount: 0, observedApplicationRetryCount: 0 });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState({}, "", "/");
});

it("forwards dashboard filters, resets page on changes and restores history after viewing details", async () => {
  const listing = ({ params }) => {
    const limit = Number(params.get("limit"));
    const page = Number(params.get("page"));
    const at = operation().startedAt;
    const rows = page === 1 ? Array.from({ length: limit }, (_, index) =>
      operation({ id: `bbbbbbbb-bbbb-4bbb-8bbb-${(limit - index).toString().padStart(12, "0")}`, startedAt: at, completedAt: at })) : [operation()];
    return historyPage(params, rows, limit + 1);
  };
  const requests = mockMonitoring((request) => request.path.endsWith("/summary") ? summary(request.params) :
    request.path === path ? listing(request) : detail());
  mount(root);
  expect(await screen.findByRole("heading", { name: "Workflow operations" })).toBeVisible();
  edit("Date range", "30");
  edit("Provider", "gemini");
  edit("Operation type", "question_generation");
  fireEvent.click(link("Operation history"));
  expect(await screen.findByText("Page 1 of 2 · 26 matching records")).toBeVisible();
  expect(screen.getByLabelText("Provider")).toHaveValue("gemini");
  expect(screen.getByLabelText("Operation type")).toHaveValue("question_generation");
  expect(screen.getByLabelText("Date range")).toHaveValue("30");
  expect(link("AI Monitoring")).toHaveAttribute("aria-current", "page");
  edit("Operations per page", "10");
  expect(await screen.findByText("Page 1 of 2 · 11 matching records")).toBeVisible();
  fireEvent.click(button("Next"));
  expect(await screen.findByText("Page 2 of 2 · 11 matching records")).toBeVisible();
  edit("Outcome", "failed");
  await screen.findByText("Page 1 of 2 · 11 matching records");
  edit("Terminal stage", "output_validation");
  edit("Error category", "local_validation");
  await waitFor(() => expect(Object.fromEntries(requests.at(-1).params)).toMatchObject({
    outcome: "failed", terminalStage: "output_validation", errorCategory: "local_validation", page: "1", limit: "10",
  }));
  await waitFor(() => expect(button("Next")).toBeEnabled());
  fireEvent.click(button("Next"));
  await screen.findByText("Page 2 of 2 · 11 matching records");
  fireEvent.click(link("View Details"));
  expect(await screen.findByRole("heading", { name: "Operation overview" })).toBeVisible();
  expect(location.pathname).toBe(detailsPath);
  expect(Object.keys(history.state.usr)).toEqual(["monitoringReturnKey"]);
  fireEvent.click(link("Back to operation history"));
  expect(await screen.findByText("Page 2 of 2 · 11 matching records")).toBeVisible();
  expect(screen.getByLabelText("Error category")).toHaveValue("local_validation");
  fireEvent.click(link("View Details"));
  await screen.findByRole("heading", { name: "Operation overview" });
  await act(async () => { history.back(); });
  expect(await screen.findByText("Page 2 of 2 · 11 matching records")).toBeVisible();
  fireEvent.click(button("Clear filters"));
  await waitFor(() => expect(Object.fromEntries(requests.at(-1).params)).toEqual({ page: "1", limit: "25" }));
});

it("shows pending, zero and truncated counts with no primary UUID column", async () => {
  mockMonitoring(({ params }) => {
    const startedAt = operation().startedAt;
    return historyPage(params, [blank(), pending(), operation()].map((row) => ({
      ...row, startedAt, completedAt: row.completedAt === null ? null : startedAt,
    })));
  });
  mount();
  const table = within(await screen.findByRole("table", { name: "Recorded AI operations" }));
  expect(table.getAllByText("Unknown (pending)")).toHaveLength(2);
  expect(table.getAllByText("0")).toHaveLength(2);
  expect(table.getByText("At least 2")).toBeVisible();
  expect(table.getByText("At least 1")).toBeVisible();
  expect(table.getByText("Incomplete")).toBeVisible();
  expect(table.queryByText(operationId)).toBeNull();
});

it("handles out-of-range history, precise empty totals, failed reads and manual retry", async () => {
  let retry = false;
  mockMonitoring(({ params }) => {
    if (retry) return json({}, 503);
    if (params.get("page") === "2") return historyPage(params, [], 1);
    if (params.has("provider")) return historyPage(params, []);
    const at = operation().startedAt;
    return historyPage(params, Array.from({ length: 25 }, (_, index) =>
      operation({ id: `aaaaaaaa-aaaa-4aaa-8aaa-${(25 - index).toString().padStart(12, "0")}`, startedAt: at, completedAt: at })), 26);
  });
  mount();
  await screen.findByText("Page 1 of 2 · 26 matching records");
  fireEvent.click(button("Next"));
  expect(await screen.findByText("No operations on this page.")).toBeVisible();
  expect(button("Next")).toBeDisabled();
  fireEvent.click(button("First page"));
  await screen.findByText("Page 1 of 2 · 26 matching records");
  retry = true;
  fireEvent.click(button("Refresh"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Monitoring data is currently unavailable");
  expect(screen.queryByRole("table")).toBeNull();
  retry = false;
  fireEvent.click(button("Retry operation history"));
  await screen.findByRole("table");
  edit("Provider", "groq");
  expect(await screen.findByText("Page 1 · 0 total pages · 0 matching records")).toBeVisible();
});

it("validates details before dispatch and displays safe missing and retry states", async () => {
  const requests = mockMonitoring(() => json({}, 404));
  mount(path + "/" + operationId.toUpperCase());
  expect(await screen.findByRole("alert")).toHaveTextContent("Invalid operation ID");
  expect(requests).toHaveLength(0);
  cleanup();
  let response = json({ message: "private" }, 404);
  mockMonitoring(() => response);
  mount(detailsPath);
  expect(await screen.findByText("This operation is missing or outside retained history.")).toBeVisible();
  response = json({ message: "private" }, 500);
  fireEvent.click(button("Refresh"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load operation details");
  response = detail();
  fireEvent.click(button("Retry operation details"));
  expect(await screen.findByText(operationId)).toBeVisible();
  expect(screen.queryByText("private")).toBeNull();
});

it("shows the recorded invocation order and distinguishes HTTP, workflow and capture metadata", async () => {
  mockMonitoring(() => detail());
  mount(detailsPath);
  const overview = within(await screen.findByRole("region", { name: "Operation overview" }));
  expect(overview.getByText("502")).toBeVisible();
  expect(overview.getByText("Local validation")).toBeVisible();
  expect(overview.getByText("At least 2")).toBeVisible();
  expect(overview.getByText("0 ms")).toBeVisible();
  const provider = within(screen.getByRole("region", { name: "Provider invocations" }));
  expect(provider.getAllByRole("heading", { level: 4 }).map((heading) => heading.textContent)).toEqual(["Invocation 1", "Invocation 2"]);
  expect(provider.getByText("503")).toBeVisible();
  expect(provider.getByText("Partial")).toBeVisible();
  expect(provider.getByText(/entries and counts shown are lower bounds/)).toBeVisible();
});

it("handles incomplete details and cancels pending details on return", async () => {
  const refresh = Promise.withResolvers();
  let count = 0;
  const requests = mockMonitoring(({ path: requested, params }) => requested === path ? historyPage(params, []) :
    count++ ? refresh.promise : detail({ ...pending(), id: operationId }));
  mount(detailsPath);
  expect(await screen.findByText(/still open at the 30-minute observation threshold/)).toBeVisible();
  expect(screen.getByText("Invocation capture is pending.")).toBeVisible();
  fireEvent.click(button("Refresh"));
  await waitFor(() => expect(requests).toHaveLength(2));
  fireEvent.click(link("Back to operation history"));
  expect(requests[1].signal.aborted).toBe(true);
  await act(async () => refresh.resolve(detail()));
  expect(screen.queryByText(operationId)).toBeNull();
});

it("clears a missing detail through pending retries and handles unavailable monitoring", async () => {
  let respond = () => detail();
  mockMonitoring(() => respond());
  mount(detailsPath);
  expect(await screen.findByText(operationId)).toBeVisible();
  respond = () => json({}, 404);
  fireEvent.click(button("Refresh"));
  await screen.findByText("This operation is missing or outside retained history.");
  expect(screen.queryByText(operationId)).toBeNull();
  const retry = Promise.withResolvers();
  respond = () => retry.promise;
  fireEvent.click(button("Refresh"));
  expect(await screen.findByText(/Loading operation details/)).toBeVisible();
  expect(screen.queryByText(operationId)).toBeNull();
  await act(async () => retry.resolve(json({}, 503)));
  expect(await screen.findByRole("alert")).toHaveTextContent("Monitoring data is currently unavailable");
  respond = () => detail();
  fireEvent.click(button("Retry operation details"));
  expect(await screen.findByText(operationId)).toBeVisible();
});

it("clears history after authorization denial and rejects unexpected detail fields", async () => {
  let denied = false;
  mockMonitoring(({ params }) => denied ? json({}, 403) : historyPage(params, [operation()]));
  mount();
  await screen.findByRole("table");
  denied = true;
  fireEvent.click(button("Refresh"));
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeVisible();
  expect(screen.queryByRole("table")).toBeNull();
  cleanup();
  mockMonitoring(() => success({ operation: { ...operation(), invocations: [], prompt: "private" } }));
  mount(detailsPath);
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load operation details");
  expect(screen.queryByText("private")).toBeNull();
});

it("scopes navigation state to the current session and enforces the maximum offset", () => {
  const capability = { isCurrent: () => true };
  const settings = { ...DEFAULT_HISTORY_FILTERS, page: 101, limit: 100 };
  const entry = { key: "one", capability, settings };
  expect(restoreHistoryFilters(entry, "one", capability)).toEqual(settings);
  expect(restoreHistoryFilters({ ...entry, settings: { ...settings, page: 102 } }, "one", capability)).toBeNull();
  expect(restoreHistoryFilters(entry, "two", capability)).toBeNull();
  expect(restoreHistoryFilters(entry, "one", { isCurrent: () => true })).toBeNull();
  expect(restoreDashboardFilters({ monitoringScope: "old", monitoringFilters: settings }, "new")).toBeNull();
  expect(restoreDashboardFilters({ monitoringScope: "current", monitoringFilters: { ...settings, provider: ["gemini"] } }, "current")).toBeNull();
});
