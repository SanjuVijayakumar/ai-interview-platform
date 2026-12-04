import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ResultsPage, { CapabilityBoundResultsPage } from "./ResultsPage.jsx";
import { getResultPage } from "../services/resultService.js";
import ProtectedSessionBoundary from "../components/auth/ProtectedSessionBoundary.jsx";
import { AuthProvider } from "../contexts/AuthContext.jsx";

vi.mock("../services/resultService.js", () => ({ getResultPage: vi.fn() }));

function resultPage(results, { page = 1, totalRecords = results.length } = {}) {
  return {
    results, count: results.length,
    pagination: { page, limit: 25, totalRecords, totalPages: Math.ceil(totalRecords / 25) },
  };
}

function renderResults() {
  const router = createMemoryRouter([
    { path: "/results", element: <ResultsPage /> },
    { path: "/results/:resultId", element: <p>Evaluation result route</p> },
    { path: "/mock-session/:sessionId", element: <p>Resume session route</p> },
    { path: "/login", element: <p>Login route</p> },
  ], { initialEntries: ["/results"] });
  return { ...render(<RouterProvider router={router} />), router };
}

beforeEach(() => {
  getResultPage.mockReset().mockResolvedValue(resultPage([
    { _id: "completed-id", status: "completed", evaluationStatus: "completed", overallScore: 91, totalQuestions: 4, interview: { title: "Frontend Engineer" }, completedAt: "2026-10-10T10:00:00.000Z" },
    { _id: "active-id", status: "in-progress", totalQuestions: 3, interview: { title: "Platform Engineer" } },
  ]));
});

afterEach(() => cleanup());

describe("ResultsPage", () => {
  it("loads persisted result history with links to evaluation and resume routes", async () => {
    renderResults();
    expect(await screen.findByRole("heading", { name: "Interview Results" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Frontend Engineer/ })).toHaveAttribute("href", "/results/completed-id");
    expect(screen.getByRole("link", { name: /Platform Engineer/ })).toHaveAttribute("href", "/mock-session/active-id");
    expect(screen.getByText("Evaluation ready")).toBeInTheDocument();
    expect(screen.getByText("91")).toBeInTheDocument();
  });

  it("shows a useful empty state", async () => {
    getResultPage.mockResolvedValueOnce(resultPage([]));
    renderResults();
    expect(await screen.findByText("No interview results yet")).toBeInTheDocument();
  });

  it("redirects to login on unauthorized result history", async () => {
    getResultPage.mockRejectedValueOnce(Object.assign(new Error("Access denied"), { status: 401 }));
    renderResults();
    expect(await screen.findByText("Login route")).toBeInTheDocument();
  });

  it("uses server order and totals, retries the requested page, and returns to a valid page", async () => {
    const newest = { _id: "latest", status: "in-progress", interview: { title: "Latest practice" } };
    const oldest = { _id: "oldest", status: "completed", interview: { title: "Oldest practice" } };
    getResultPage.mockResolvedValueOnce(resultPage([newest], { totalRecords: 26 }))
      .mockRejectedValueOnce(new Error("Temporary error"))
      .mockResolvedValueOnce(resultPage([oldest], { page: 2, totalRecords: 26 }))
      .mockResolvedValueOnce(resultPage([newest], { totalRecords: 26 }))
      .mockResolvedValueOnce(resultPage([], { page: 2, totalRecords: 25 }))
      .mockResolvedValueOnce(resultPage([newest], { totalRecords: 25 }));
    const click = (name) => act(async () => fireEvent.click(screen.getByRole("button", { name })));
    renderResults();
    expect(await screen.findByText("26 results")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await click("Next page");
    expect(screen.getByRole("alert")).toHaveTextContent("Temporary error");
    await click("Try again");
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Oldest practice/ })).toHaveAttribute("href", "/results/oldest");
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    await click("Previous page");
    expect(screen.getByRole("link", { name: /Latest practice/ })).toHaveAttribute("href", "/mock-session/latest");
    await click("Next page");
    expect(screen.getByText("25 results")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Result pagination" })).not.toBeInTheDocument();
    expect(getResultPage.mock.calls.map(([query]) => query)).toEqual(
      [1, 2, 2, 1, 2, 1].map((page) => ({ page, limit: 25 })),
    );
  });

  it("aborts a pending result page when the originating capability changes", async () => {
    let resolve;
    getResultPage.mockReturnValueOnce(new Promise((settle) => { resolve = settle; }));
    const old = { fetch: vi.fn(), isCurrent: () => true };
    const replacement = { fetch: vi.fn(), isCurrent: () => true };
    const tree = (capability) => <MemoryRouter><CapabilityBoundResultsPage capability={capability} /></MemoryRouter>;
    const view = render(tree(old));
    await act(async () => {});
    const [, { signal }] = getResultPage.mock.lastCall;
    view.rerender(tree(replacement));
    expect(signal.aborted).toBe(true);
    await act(async () => resolve(resultPage([{ _id: "stale", interview: { title: "Stale result" } }])));
    expect(screen.getByRole("alert")).toHaveTextContent("The authentication session for your results is unavailable.");
    expect(screen.queryByText("Stale result")).not.toBeInTheDocument();
    expect(getResultPage).toHaveBeenCalledOnce();
  });
});

describe("capability-bound result history", () => {
  const token = "synthetic-history-token";
  const api = "http://localhost:5000/api";

  beforeEach(async () => {
    const real = await vi.importActual("../services/resultService.js");
    getResultPage.mockReset().mockImplementation(real.getResultPage);
    localStorage.setItem("token", token);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function response(body, status = 200) {
    return new Response(JSON.stringify(body), { status });
  }

  function planHistory(history) {
    const user = { id: "a".repeat(24), name: "History Test", email: "history@example.test", role: "user" };
    return vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(response({ success: true, user }))
      .mockImplementationOnce(() => history));
  }

  async function mount() {
    const router = createMemoryRouter([
      { path: "/results", element: <ProtectedSessionBoundary>
        {({ capability }) => <CapabilityBoundResultsPage capability={capability} />}
      </ProtectedSessionBoundary> },
      { path: "/login", element: <p>Login route</p> },
    ], { initialEntries: ["/results"] });
    let view;
    await act(async () => { view = render(<AuthProvider><RouterProvider router={router} /></AuthProvider>); });
    return view;
  }

  function assertHistoryCall(index = 2) {
    expect(fetch).toHaveBeenNthCalledWith(index, api + "/results?page=1&limit=25", expect.objectContaining({
      method: "GET", headers: new Headers({ Authorization: "Bearer " + token }), signal: expect.any(AbortSignal),
    }));
  }

  it("loads history using the provider's bearer and displays zero but no null score", async () => {
    let resolve;
    planHistory(new Promise((settle) => { resolve = settle; }));
    await mount();
    assertHistoryCall();
    expect(screen.getByRole("status", { name: "Loading interview results" })).toBeInTheDocument();
    await act(async () => resolve(response({ success: true, ...resultPage([
      { _id: "zero", status: "completed", answers: [], overallScore: 0, interview: { title: "Zero score" } },
      { _id: "active", status: "in-progress", answers: [], overallScore: null, interview: { title: "In progress" } },
    ]) })));
    expect(screen.getByRole("link", { name: /Zero score/ })).toHaveTextContent("0 / 100");
    expect(screen.getByRole("link", { name: /In progress/ })).not.toHaveTextContent("/ 100");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("preserves the session after resource 403 and retries the history GET with the same bearer", async () => {
    planHistory(response({ message: "Private error" }, 403));
    await mount();
    expect(screen.getByRole("alert")).toHaveTextContent("You do not have permission");
    expect(localStorage.getItem("token")).toBe(token);
    fetch.mockResolvedValueOnce(response({ success: true, ...resultPage([]) }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    assertHistoryCall(3);
    expect(screen.getByText("No interview results yet")).toBeInTheDocument();
  });
});
