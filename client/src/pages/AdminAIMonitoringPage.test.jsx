import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import App from "../App.jsx";
import { json } from "../test/adminInterviewFixtures.js";
import { button, day, edit, mockMonitoring, root, summary } from "../test/adminMonitoringFixtures.js";

function mount() {
  history.replaceState({}, "", root);
  render(<StrictMode><App /></StrictMode>);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState({}, "", "/");
});

it("requires an administrator before loading monitoring", async () => {
  const requests = mockMonitoring(() => { throw new Error("Unexpected monitoring request"); }, "user");
  mount();
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeVisible();
  expect(requests).toEqual([]);
});

it("renders recording, duration, invocation, usage and error metrics with accessible outcome values", async () => {
  const requests = mockMonitoring(({ params }) => summary(params));
  mount();
  expect(await screen.findByRole("heading", { name: "Workflow operations" })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect([...requests[0].params]).toEqual([]);
  const outcomes = within(screen.getByRole("region", { name: "Operation outcomes" }));
  expect(outcomes.getByText("Incomplete")).toBeVisible();
  expect(outcomes.getAllByText("0")).toHaveLength(3);
  expect(within(screen.getByRole("region", { name: "AI operation duration" })).getByText("0 ms")).toBeVisible();
  expect(within(screen.getByRole("region", { name: "AI operation duration" })).getByText("1.5 s")).toBeVisible();
  expect(within(screen.getByRole("region", { name: "Gemini" })).getByText("Observed invocations")).toBeVisible();
  const usage = within(screen.getByRole("region", { name: "Token usage" }));
  expect(usage.getByText("0")).toBeVisible();
  expect(usage.getAllByText("1 known invocation · 50% coverage")).toHaveLength(2);
  expect(usage.getByText("Outside display range")).toBeVisible();
  expect(screen.getAllByText("N/A").length).toBeGreaterThan(0);
  expect(screen.getByText(/truncated invocation capture/)).toBeVisible();
  expect(screen.getByText(/Last successful observation/).querySelector("time")).toHaveAttribute("dateTime");
  expect(within(screen.getByRole("table", { name: "Workflow errors" })).getByText("Local validation")).toBeVisible();
  expect(within(screen.getByRole("table", { name: "Provider errors" })).getByText("Provider unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Operation history" })).toHaveAttribute("href", root + "/operations");
});

it("changes date presets, validates custom UTC ranges, and applies and clears enum filters", async () => {
  const requests = mockMonitoring(({ params }) => summary(params));
  mount();
  await screen.findByRole("heading", { name: "Workflow operations" });
  for (const [preset, days] of [["1", 1], ["30", 30]]) {
    edit("Date range", preset);
    await waitFor(() => expect(requests.at(-1).params.get("from")).not.toBeNull());
    await waitFor(() => {
      const { params } = requests.at(-1);
      expect(Date.parse(params.get("to")) - Date.parse(params.get("from"))).toBe(days * day);
    });
  }
  edit("Date range", "custom");
  const count = requests.length;
  edit("From (UTC)", "2025-01-03T00:00");
  edit("To (UTC, exclusive)", "2025-01-01T00:00");
  expect(screen.getByRole("alert")).toHaveTextContent("Enter a UTC start and end");
  edit("To (UTC, exclusive)", "2099-01-01T00:00");
  expect(button("Refresh")).toBeDisabled();
  expect(requests).toHaveLength(count);
  edit("To (UTC, exclusive)", "2025-01-04T00:00");
  await waitFor(() => expect(requests.at(-1).params.get("from")).toBe("2025-01-03T00:00:00.000Z"));
  edit("Provider", "unresolved");
  edit("Operation type", "answer_evaluation");
  await waitFor(() => expect(Object.fromEntries(requests.at(-1).params)).toMatchObject({ provider: "unresolved", operationType: "answer_evaluation" }));
  fireEvent.click(button("Clear filters"));
  await waitFor(() => expect([...requests.at(-1).params]).toEqual([]));
});

it("distinguishes unavailable, malformed, failed and empty reads and supports keyboard retry", async () => {
  let response = () => json({ message: "private" }, 503);
  const requests = mockMonitoring(({ params }) => response(params));
  mount();
  expect(await screen.findByRole("alert")).toHaveTextContent("Monitoring data is currently unavailable");
  expect(screen.queryByText("Recorded operations")).toBeNull();
  const retry = button("Retry monitoring summary");
  expect(retry).toHaveClass("theme-focus-ring");
  response = () => json({ success: true, data: {} });
  retry.focus();
  await userEvent.keyboard("{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not load monitoring summary");
  response = () => json({ message: "private" }, 500);
  fireEvent.click(button("Retry monitoring summary"));
  await waitFor(() => expect(requests).toHaveLength(3));
  await screen.findByRole("alert");
  response = (params) => summary(params, true);
  fireEvent.click(button("Retry monitoring summary"));
  expect(await screen.findByText("No monitoring operations match this window and filters.")).toBeVisible();
  expect(screen.queryByText("private")).toBeNull();
});

it("suppresses stale filter responses, deduplicates refresh, and cancels on navigation", async () => {
  const initial = Promise.withResolvers();
  const refresh = Promise.withResolvers();
  let calls = 0;
  const requests = mockMonitoring(({ params }) => [initial.promise, summary(params, true), refresh.promise][calls++]);
  mount();
  expect(await screen.findByText(/Loading monitoring summary/)).toBeVisible();
  await waitFor(() => expect(requests).toHaveLength(1));
  edit("Provider", "groq");
  expect(await screen.findByText("No monitoring operations match this window and filters.")).toBeVisible();
  expect(requests[0].signal.aborted).toBe(true);
  await act(async () => initial.resolve(summary(requests[0].params)));
  expect(screen.queryByText(/truncated invocation capture/)).toBeNull();
  fireEvent.click(button("Refresh"));
  expect(button("Refresh")).toBeDisabled();
  fireEvent.click(button("Refresh"));
  await waitFor(() => expect(requests).toHaveLength(3));
  fireEvent.click(screen.getByRole("link", { name: "Activity Logs" }));
  expect(requests[2].signal.aborted).toBe(true);
});

it("clears displayed monitoring data when authorization is lost", async () => {
  let denied = false;
  mockMonitoring(({ params }) => denied ? json({}, 403) : summary(params));
  mount();
  await screen.findByRole("heading", { name: "Workflow operations" });
  denied = true;
  fireEvent.click(button("Refresh"));
  expect(await screen.findByRole("heading", { name: "Access Denied" })).toBeVisible();
  expect(screen.queryByText("Recorded operations")).toBeNull();
});
