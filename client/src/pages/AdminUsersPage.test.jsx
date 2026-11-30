import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App.jsx";

const api = "http://localhost:5000/api";
const token = "synthetic-users-admin";
const nextToken = "synthetic-replacement-admin";
const admin = { id: "a".repeat(24), name: "Admin One", email: "admin@example.test", role: "admin" };
const row = { id: "c".repeat(24), name: "Ada Lovelace", email: "ada@example.test", role: "user",
  createdAt: "2026-01-02T00:00:00.000Z", accountStatus: "active" };
const legacy = { id: null, name: null, email: null, role: null, createdAt: null, accountStatus: "unknown" };

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const query = ({ params }) => Object.fromEntries(params);
function listing({ params }, users = [row], totalRecords = 52) {
  const page = Number(params.get("page"));
  const limit = Number(params.get("limit"));
  return json({ success: true, data: {
    users, pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) },
  } });
}

function deferred() {
  let resolve;
  const promise = new Promise((settle) => { resolve = settle; });
  return { promise, resolve };
}

let respond;
let requests;
let unexpected;
beforeEach(() => {
  localStorage.setItem("token", token);
  window.history.replaceState({}, "", "/admin/users");
  requests = [];
  unexpected = [];
  respond = (request) => listing(request);
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    const { pathname, searchParams: params } = new URL(url);
    const bearer = new Headers(options?.headers).get("Authorization");
    const account = bearer === `Bearer ${nextToken}` ? { ...admin, id: "b".repeat(24) } : admin;
    if (url === `${api}/health`) return json({ message: "Backend is available" });
    if (url === `${api}/auth/profile`) return json({ success: true, user: account });
    if (url === `${api}/admin/me`) return json({ success: true, data: { userId: account.id, role: "admin" } });
    if (pathname === `/api/admin/users/${row.id}` || pathname === `/api/admin/users/${row.id}/interviews`) {
      return json({ success: false, message: "User not found." }, 404);
    }
    if (pathname === "/api/admin/users" && options?.method === "GET") {
      const request = { params, bearer, signal: options.signal };
      requests.push(request);
      return respond(request, requests.length);
    }
    unexpected.push(url);
    throw new Error("Unexpected request");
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

const button = (name) => screen.getByRole("button", { name, exact: true });
const change = (label, value) => fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
const pagination = () => within(screen.getByRole("navigation", { name: "User pagination" }));

it("loads the default query once in Strict Mode and renders legacy rows safely", async () => {
  const pending = deferred();
  respond = () => pending.promise;
  render(<StrictMode><App /></StrictMode>);
  expect(await screen.findByText("Loading users")).toBeInTheDocument();
  expect(button("Refresh")).toBeDisabled();
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(query(requests[0])).toEqual({ page: "1", limit: "25", sortBy: "createdAt", sortOrder: "desc" });
  expect(requests[0].bearer).toBe(`Bearer ${token}`);
  await act(async () => pending.resolve(listing(requests[0], [
    row, legacy, { ...row, id: "d".repeat(24), name: "Admin Two", email: "admin-two@example.test", role: "admin" },
  ])));
  expect(requests).toHaveLength(1);
  const table = within(screen.getByRole("table"));
  expect(table.getByRole("rowheader", { name: row.name })).toBeVisible();
  expect(table.getByText("AL")).toBeVisible();
  expect(table.getByText(row.email)).toBeVisible();
  expect(table.getByText("Regular user")).toBeVisible();
  expect(table.getByText("Administrator")).toBeVisible();
  expect(table.getByText("Date unavailable")).toBeVisible();
  expect(table.getByText("Name unavailable")).toBeVisible();
  expect(table.getByText("Email unavailable")).toBeVisible();
  expect(table.getByText("Unknown")).toBeVisible();
  expect(table.getAllByRole("link", { name: /View Details/ })).toHaveLength(2);
  expect(within(table.getByRole("rowheader", { name: "Name unavailable" }).closest("tr")).queryByRole("link")).toBeNull();
  expect(table.getByRole("columnheader", { name: "Registration date" })).toHaveAttribute("aria-sort", "descending");
  expect(pagination().getByText("Page 1 of 3 · 52 matching records")).toBeVisible();
});

it.each(["valid", "malformed", "replacement"])("restores listing state only for a valid return in the same lifecycle (%s)", async (mode) => {
  render(<App />);
  await screen.findByText(row.email);
  change("Role", "user");
  await screen.findByText(row.email);
  change("Account Status", "active");
  await screen.findByText(row.email);
  change("Rows per page", "10");
  await screen.findByText(row.email);
  fireEvent.click(button("Email"));
  await screen.findByText(row.email);
  vi.useFakeTimers();
  change("Search by name or email", row.email);
  await act(async () => vi.advanceTimersByTimeAsync(400));
  vi.useRealTimers();
  await screen.findByText(row.email);
  fireEvent.click(button("Next"));
  await screen.findByText(row.email);
  const viewDetails = screen.getByRole("link", { name: `View Details for ${row.name}` });
  expect(viewDetails).toHaveAttribute("href", `/admin/users/${row.id}`);
  fireEvent.click(viewDetails);
  await screen.findByRole("heading", { name: "User Not Found" });
  expect(window.location.search).toBe("");
  expect(window.location.href).not.toContain(row.email);

  if (mode === "malformed") {
    const locationState = window.history.state;
    await act(async () => {
      window.history.replaceState({
        ...locationState, usr: { ...locationState.usr, userQuery: { ...locationState.usr.userQuery, limit: 101 } },
      }, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
  }

  if (mode === "replacement") {
    await act(async () => {
      localStorage.setItem("token", nextToken);
      window.dispatchEvent(new StorageEvent("storage", {
        key: "token", oldValue: token, newValue: nextToken, storageArea: localStorage,
      }));
    });
    await screen.findByRole("heading", { name: "User Not Found" });
  }

  fireEvent.click(screen.getByRole("link", { name: "Back to Users" }));
  await screen.findByText(row.email);
  const expected = mode === "valid"
    ? { page: "2", limit: "10", search: row.email, role: "user", accountStatus: "active", sortBy: "email", sortOrder: "asc" }
    : { page: "1", limit: "25", sortBy: "createdAt", sortOrder: "desc" };
  expect(query(requests.at(-1))).toEqual(expected);
  expect(screen.getByRole("searchbox")).toHaveValue(expected.search ?? "");
  expect(screen.getByLabelText("Role", { exact: true })).toHaveValue(expected.role ?? "");
  expect(screen.getByLabelText("Account Status", { exact: true })).toHaveValue(expected.accountStatus ?? "");
  expect(screen.getByLabelText("Rows per page")).toHaveValue(expected.limit);
  expect(window.location.href).not.toContain(row.email);
});

it("resets pagination on a status filter change and restores all rows when cleared", async () => {
  respond = (request) => listing(request, request.params.get("accountStatus") === "suspended"
    ? [{ ...row, accountStatus: "suspended" }] : [row]);
  render(<App />);
  expect(await within(await screen.findByRole("table")).findByText("Active")).toBeVisible();
  fireEvent.click(button("Next"));
  await waitFor(() => expect(query(requests.at(-1)).page).toBe("2"));
  change("Account Status", "suspended");
  await waitFor(() => expect(query(requests.at(-1))).toMatchObject({ page: "1", accountStatus: "suspended" }));
  expect(await within(screen.getByRole("table")).findByText("Suspended")).toBeVisible();
  fireEvent.click(button("Clear Filters"));
  expect(await within(screen.getByRole("table")).findByText("Active")).toBeVisible();
  expect(query(requests.at(-1))).not.toHaveProperty("accountStatus");
});

it("debounces literal search, hides obsolete rows, resets the page, and clears filters", async () => {
  render(<App />);
  await screen.findByText(row.email);
  fireEvent.click(button("Next"));
  await waitFor(() => expect(button("Next")).toBeEnabled());
  expect(query(requests.at(-1)).page).toBe("2");
  vi.useFakeTimers();
  change("Search by name or email", "older");
  await act(async () => vi.advanceTimersByTimeAsync(399));
  expect(requests).toHaveLength(2);
  expect(screen.queryByText(row.email)).toBeNull();
  change("Search by name or email", "Ada+[QA]&x=#");
  await act(async () => vi.advanceTimersByTimeAsync(399));
  expect(requests).toHaveLength(2);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(query(requests.at(-1))).toMatchObject({ search: "Ada+[QA]&x=#", page: "1" });
  vi.useRealTimers();

  change("Role", "admin");
  await waitFor(() => expect(query(requests.at(-1))).toMatchObject({ role: "admin", search: "Ada+[QA]&x=#" }));
  fireEvent.click(button("Clear Filters"));
  await waitFor(() => expect(query(requests.at(-1))).toEqual({ page: "1", limit: "25", sortBy: "createdAt", sortOrder: "desc" }));
  expect(screen.getByRole("searchbox")).toHaveValue("");
  expect(screen.getByLabelText("Role", { exact: true })).toHaveValue("");
});

it("caps input at 100 characters and cleans up an unmounted debounce timer", async () => {
  const view = render(<App />);
  await screen.findByText(row.email);
  vi.useFakeTimers();
  change("Search by name or email", "😀".repeat(101));
  expect(screen.getByRole("searchbox")).toHaveValue("😀".repeat(100));
  view.unmount();
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(requests).toHaveLength(1);
});

it("uses server-side sorting, page sizes, previous and next, and resets on query changes", async () => {
  render(<App />);
  await screen.findByText(row.email);
  async function click(name, expected) {
    fireEvent.click(button(name));
    await waitFor(() => expect(query(requests.at(-1))).toMatchObject(expected));
    await screen.findByText(row.email);
  }
  await click("Next", { page: "2" });
  await click("Name", { page: "1", sortBy: "name", sortOrder: "asc" });
  await click("Name", { sortBy: "name", sortOrder: "desc" });
  expect(screen.getByRole("columnheader", { name: "Name" })).toHaveAttribute("aria-sort", "descending");
  await click("Email", { sortBy: "email", sortOrder: "asc" });
  await click("Role", { sortBy: "role", sortOrder: "asc" });
  await click("Registration date", { sortBy: "createdAt", sortOrder: "asc" });
  await click("Next", { page: "2" });
  change("Rows per page", "10");
  await waitFor(() => expect(query(requests.at(-1))).toMatchObject({ page: "1", limit: "10" }));
  await screen.findByText(row.email);
  await click("Next", { page: "2" });
  await click("Previous", { page: "1" });
  await click("Next", { page: "2" });
  change("Role", "user");
  await waitFor(() => expect(query(requests.at(-1))).toMatchObject({ page: "1", role: "user" }));
});

it("stops at the greatest supported offset even when the count has more pages", async () => {
  respond = (request) => listing(request, [], 20_000);
  render(<App />);
  await screen.findByText(/Pagination is limited/);
  change("Rows per page", "100");
  await waitFor(() => expect(query(requests.at(-1)).limit).toBe("100"));
  const next = button("Next");
  for (let page = 2; page <= 101; page += 1) {
    await act(async () => { fireEvent.click(next); });
    expect(query(requests.at(-1)).page).toBe(String(page));
  }
  expect(next).toBeDisabled();
  expect(pagination().getByText(/Page 101 of 200/)).toBeVisible();
  fireEvent.click(next);
  expect(requests).toHaveLength(102);
}, 20_000);

it("distinguishes an empty platform, no matches, and an out-of-range page without retrying", async () => {
  respond = (request) => listing(request, [], 0);
  render(<App />);
  expect(await screen.findByText("No user accounts have been registered.")).toBeVisible();
  expect(button("Previous")).toBeDisabled();
  expect(button("Next")).toBeDisabled();
  change("Role", "admin");
  expect(await screen.findByText("No users match your filters.")).toBeVisible();
  respond = (request) => listing(request);
  fireEvent.click(button("Clear Filters"));
  await screen.findByText(row.email);
  respond = (request) => listing(request, [], 2);
  fireEvent.click(button("Next"));
  expect(await screen.findByText("No users on this page.")).toBeVisible();
  expect(button("Next")).toBeDisabled();
  expect(requests).toHaveLength(4);
  respond = (request) => listing(request);
  fireEvent.click(button("First page"));
  await screen.findByText(row.email);
  expect(query(requests.at(-1)).page).toBe("1");
});

it("recovers from an initial error and retains same-query data when a refresh fails", async () => {
  const refresh = deferred();
  respond = (request, attempt) => {
    if (attempt === 1) return json({}, 503);
    if (attempt === 3) return refresh.promise;
    return listing(request);
  };
  render(<App />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Users could not be loaded.");
  fireEvent.click(button("Retry"));
  await screen.findByText(row.email);
  const refreshButton = button("Refresh");
  act(() => {
    fireEvent.click(refreshButton);
    fireEvent.click(refreshButton);
  });
  expect(button("Refreshing…")).toBeDisabled();
  expect(screen.getByText(row.email)).toBeVisible();
  expect(requests).toHaveLength(3);
  await act(async () => refresh.resolve(json({}, 500)));
  expect(screen.getByRole("alert")).toHaveTextContent("Refresh failed. Showing previously loaded results.");
  expect(screen.getByText(row.email)).toBeVisible();
  fireEvent.click(button("Retry"));
  await waitFor(() => expect(button("Refresh")).toBeEnabled());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(requests).toHaveLength(4);
});

it("cancels obsolete requests and ignores late responses even if the transport completes them", async () => {
  const abandoned = deferred();
  respond = (request, attempt) => attempt === 1 ? abandoned.promise : listing(request, [{ ...row, name: "Current listing" }]);
  const view = render(<App />);
  await screen.findByText("Loading users");
  change("Role", "user");
  await screen.findByText("Current listing");
  expect(requests[0].signal.aborted).toBe(true);
  await act(async () => abandoned.resolve(listing(requests[0], [{ ...row, name: "Obsolete listing" }])));
  expect(screen.queryByText("Obsolete listing")).toBeNull();
  const pending = deferred();
  respond = () => pending.promise;
  fireEvent.click(button("Refresh"));
  view.unmount();
  expect(requests.at(-1).signal.aborted).toBe(true);
  await act(async () => pending.resolve(listing(requests.at(-1))));
});

it.each([[401, "Sign in to PrepX"], [403, "Access Denied"]])(
  "removes loaded user information when the provider receives HTTP %i",
  async (status, heading) => {
    respond = (request, attempt) => attempt === 1 ? listing(request) : json({}, status);
    render(<App />);
    await screen.findByText(row.email);
    fireEvent.click(button("Refresh"));
    expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
    expect(screen.queryByText(row.email)).toBeNull();
    expect(requests).toHaveLength(2);
  },
);

it("never shows the previous administrator's rows after a session replacement", async () => {
  const abandoned = deferred();
  respond = (request, attempt) => attempt === 2 ? abandoned.promise
    : listing(request, [{ ...row, name: attempt === 1 ? "Previous session row" : "Replacement session row" }]);
  render(<App />);
  await screen.findByText("Previous session row");
  fireEvent.click(button("Refresh"));
  await act(async () => {
    localStorage.setItem("token", nextToken);
    window.dispatchEvent(new StorageEvent("storage", {
      key: "token", oldValue: token, newValue: nextToken, storageArea: localStorage,
    }));
  });
  await screen.findByText("Replacement session row");
  expect(requests[1].signal.aborted).toBe(true);
  expect(requests[2].bearer).toBe(`Bearer ${nextToken}`);
  await act(async () => abandoned.resolve(listing(requests[1], [{ ...row, name: "Late private row" }])));
  expect(screen.queryByText("Previous session row")).toBeNull();
  expect(screen.queryByText("Late private row")).toBeNull();
});
