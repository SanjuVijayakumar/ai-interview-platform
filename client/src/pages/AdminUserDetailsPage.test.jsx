import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App.jsx";

const api = "http://localhost:5000/api";
const token = "synthetic-details-admin";
const replacement = "synthetic-details-replacement";
const id = "c".repeat(24);
const otherId = "d".repeat(24);
const date = "2026-01-02T00:00:00.000Z";
const admin = { id: "a".repeat(24), name: "First Admin", email: "admin@example.test", role: "admin" };
const path = (target = id) => `/admin/users/${target}`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const success = (data) => json({ success: true, data });

function account(target = id, userFields = {}, evaluationFields = {}, accountManagementAvailable = false) {
  return success({
    user: { id: target, name: "Ada Lovelace", email: "ada@example.test", role: "user", createdAt: date,
      skills: ["React", "Node.js"], experience: 0, targetRole: "",
      accountStatus: "active", accountStatusVersion: 0, accountStatusChangedAt: null, ...userFields },
    accountManagementAvailable,
    interviews: { total: 42, completed: 10, pending: 32 },
    attempts: { total: 16, completed: 11, inProgress: 2, unknownStatus: 3 },
    evaluations: { status: { "not-requested": 1, pending: 2, completed: 3, failed: 4, unknown: 1 },
      averageScore: 0, scoredAttempts: 3, ...evaluationFields },
  });
}

const interview = { id: "f".repeat(24), title: "Systems interview", category: "technical",
  difficulty: "Advanced", practiceStatus: "in-progress", createdAt: date, attemptCount: 7 };

function history(request, interviews = [interview], totalRecords = 26) {
  const { page, limit } = request;
  return success({ interviews, pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) } });
}

function deferred() {
  let resolve;
  const promise = new Promise((settle) => { resolve = settle; });
  return { promise, resolve };
}

let respond;
let requests;
let unexpected;
let mutations;
let mutate;
let listUsers;
beforeEach(() => {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
  }
  localStorage.setItem("token", token);
  window.history.replaceState({}, "", path());
  requests = [];
  unexpected = [];
  mutations = [];
  mutate = () => { throw new Error("Unexpected mutation"); };
  listUsers = null;
  respond = (request) => request.history ? history(request) : account(request.target);
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const bearer = new Headers(options?.headers).get("Authorization");
    const identity = bearer === `Bearer ${replacement}` ? { ...admin, id: "b".repeat(24), name: "Second Admin" } : admin;
    if (url === `${api}/health`) return json({ message: "Backend is available" });
    if (url === `${api}/auth/profile`) return json({ success: true, user: identity });
    if (url === `${api}/admin/me`) return success({ userId: identity.id, role: "admin" });
    const action = /^\/api\/admin\/users\/([^/]+)\/(account-status\/step-up|suspend|reactivate)$/.exec(pathname);
    if (action && options?.method === "POST") {
      const headers = new Headers(options.headers);
      const request = { target: action[1], action: action[2], bearer, signal: options.signal,
        key: headers.get("Idempotency-Key"), proof: headers.get("X-Admin-Reauth"), body: JSON.parse(options.body) };
      mutations.push(request);
      return mutate(request);
    }
    if (pathname === "/api/admin/users" && listUsers) return listUsers(searchParams);
    const match = /^\/api\/admin\/users\/([^/]+)(\/interviews)?$/.exec(pathname);
    if (match && options?.method === "GET") {
      const request = { target: match[1], history: Boolean(match[2]), bearer, signal: options.signal,
        page: Number(searchParams.get("page")), limit: Number(searchParams.get("limit")) };
      requests.push(request);
      return respond(request);
    }
    unexpected.push(url);
    throw new Error("Unexpected request");
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
  expect(unexpected).toEqual([]);
});

const button = (name) => screen.getByRole("button", { name });
const overview = () => within(screen.getByRole("region", { name: "Account Overview" }));
const historySection = () => within(screen.getByRole("region", { name: "Interview History", exact: true }));
const detailCalls = () => requests.filter((request) => !request.history);
const historyCalls = () => requests.filter((request) => request.history);

const proof = "synthetic.stepup.proof";
const stepUp = () => success({ proof, expiresAt: date });
const failed = (status, code) => json({ success: false, code, message: "private backend message" }, status);
const receipt = (request, replayed = false) => success({
  userId: request.target,
  previousStatus: request.action === "suspend" ? "active" : "suspended",
  accountStatus: request.action === "suspend" ? "suspended" : "active",
  accountStatusVersion: request.body.expectedVersion + 1, changedAt: date,
  requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", auditEventId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", replayed,
});
const namePassword = "Administrator password (required)";
const nameReason = "Reason (required)";
const setInput = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const openSuspension = async () => fireEvent.click(await screen.findByRole("button", { name: "Suspend User" }));

function visit(target) {
  window.history.pushState({}, "", path(target));
  window.dispatchEvent(new PopStateEvent("popstate"));
}

it("renders account, professional profile, statistics, and ordered history from independent GETs in Strict Mode", async () => {
  respond = (request) => request.history
    ? history(request, [interview, { ...interview, id: null, title: null, category: null,
      difficulty: null, createdAt: null, practiceStatus: "scheduled", attemptCount: 0 }])
    : account(request.target);
  render(<StrictMode><App /></StrictMode>);
  expect(await screen.findByRole("heading", { name: "Ada Lovelace" })).toBeVisible();
  expect(overview().getByText("AL")).toBeVisible();
  expect(overview().getByText("ada@example.test")).toBeVisible();
  expect(overview().getByText("Regular user")).toBeVisible();
  expect(overview().getByText("Registration date").nextElementSibling.firstChild).toHaveAttribute("datetime", date);
  expect(overview().getByText("React")).toBeVisible();
  expect(overview().getByText("Node.js")).toBeVisible();
  expect(overview().getByText("Years of experience").nextElementSibling).toHaveTextContent(/^0$/);
  expect(overview().getByText("No target role set")).toBeVisible();
  for (const [section, fields] of [
    ["Interview Statistics", { "Total interviews": 42, "Completed interviews": 10, "Pending interviews": 32 }],
    ["Practice Attempts", { "Total attempts": 16, "Completed attempts": 11, "In-progress attempts": 2, "Unknown status attempts": 3 }],
    ["Evaluation Performance", { "Average evaluation score": "0 / 100", "Scored attempts": 3,
      "Not requested": 1, Pending: 2, Completed: 3, Failed: 4, Unknown: 1 }],
  ]) {
    const region = within(screen.getByRole("region", { name: section }));
    for (const [label, value] of Object.entries(fields)) {
      expect(region.getByText(label, { exact: true }).nextElementSibling.textContent).toBe(String(value));
    }
  }
  expect(screen.getByText(/retained attempts from deleted interviews/)).toBeVisible();
  const table = within(await screen.findByRole("table"));
  expect(table.getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual(["Systems interview", "Title unavailable"]);
  for (const value of ["technical", "Advanced", "In progress", "7", "Category unavailable", "Difficulty unavailable", "Scheduled", "Date unavailable"]) {
    expect(table.getByText(value)).toBeVisible();
  }
  expect(requests).toHaveLength(2);
  expect(requests.every(({ bearer }) => bearer === `Bearer ${token}`)).toBe(true);
});

it.each([[null, "Not available"], [[], "No skills listed"]])("distinguishes legacy fields and skills %j", async (skills, skillsLabel) => {
  respond = (request) => request.history ? history(request, [], 0) : account(id, {
    name: null, role: null, email: null, createdAt: null, skills, experience: null, targetRole: null,
  }, { scoredAttempts: 0, averageScore: null });
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Name unavailable" })).toBeVisible();
  expect(overview().getByText("Email unavailable")).toBeVisible();
  expect(overview().getByText("Date unavailable")).toBeVisible();
  expect(overview().getByText("Role").nextElementSibling).toHaveTextContent("Unknown");
  expect(overview().queryByText("Regular user")).toBeNull();
  expect(overview().getByText("Skills").nextElementSibling).toHaveTextContent(skillsLabel);
  expect(overview().getByText("Target role").nextElementSibling).toHaveTextContent("Not available");
  expect(overview().getByText("Years of experience").nextElementSibling).toHaveTextContent("Not available");
  expect(overview().getByText("N/A")).toBeVisible();
  expect(await screen.findByText("No interview history.")).toBeVisible();
  expect(button("Previous")).toBeDisabled();
  expect(button("Next")).toBeDisabled();
});

it("paginates history independently, recovers an out-of-range page, and resets on page-size changes", async () => {
  respond = (request) => !request.history ? account() : request.page === 2
    ? history(request, [], 1) : history(request);
  render(<App />);
  expect(await screen.findByText("Page 1 of 2 · 26 matching interviews")).toBeVisible();
  fireEvent.click(button("Next"));
  expect(await screen.findByText("This page is no longer available.")).toBeVisible();
  expect(screen.getByText("Page 2 of 1 · 1 matching interviews")).toBeVisible();
  expect(button("Next")).toBeDisabled();
  fireEvent.click(button("First page"));
  await screen.findByText("Page 1 of 2 · 26 matching interviews");
  const size = screen.getByLabelText("Interviews per page");
  expect(within(size).getAllByRole("option").map((option) => option.value)).toEqual(["10", "25", "50", "100"]);
  fireEvent.change(size, { target: { value: "10" } });
  await screen.findByText("Page 1 of 3 · 26 matching interviews");
  fireEvent.click(button("Next"));
  await screen.findByText("This page is no longer available.");
  fireEvent.click(button("Previous"));
  await screen.findByText("Page 1 of 3 · 26 matching interviews");
  expect(historyCalls().map(({ page, limit }) => [page, limit])).toEqual([[1, 25], [2, 25], [1, 25], [1, 10], [2, 10], [1, 10]]);
  expect(detailCalls()).toHaveLength(1);
});

it("keeps independent loading and retry states and retains matching results after refresh errors", async () => {
  const loadingAccount = deferred();
  respond = (request) => request.history ? json({ message: "private error" }, 503) : loadingAccount.promise;
  render(<App />);
  expect(await screen.findByText("Could not load interview history.")).toBeVisible();
  expect(overview().getByRole("status")).toHaveTextContent("Loading account overview");
  respond = (request) => history(request);
  fireEvent.click(button("Retry interview history"));
  await screen.findByRole("table");
  expect(detailCalls()).toHaveLength(1);
  await act(async () => loadingAccount.resolve(json({}, 500)));
  expect(overview().getByRole("alert")).toHaveTextContent("Could not load account overview.");
  respond = () => account();
  fireEvent.click(button("Retry account overview"));
  await screen.findByText("Ada Lovelace");
  expect(historyCalls()).toHaveLength(2);

  const pending = deferred();
  respond = async () => {
    await pending.promise;
    return json({}, 500);
  };
  const historyRefresh = button("Refresh interview history");
  const accountRefresh = button("Refresh account overview");
  act(() => {
    fireEvent.click(historyRefresh);
    fireEvent.click(historyRefresh);
    fireEvent.click(accountRefresh);
    fireEvent.click(accountRefresh);
  });
  expect(historyRefresh).toBeDisabled();
  expect(accountRefresh).toBeDisabled();
  expect(detailCalls()).toHaveLength(3);
  expect(historyCalls()).toHaveLength(3);
  await act(async () => pending.resolve());
  expect(overview().getByRole("alert")).toHaveTextContent(/Showing previously loaded results/);
  expect(historySection().getByRole("alert")).toHaveTextContent(/Showing previously loaded results/);
  expect(screen.getByText("Ada Lovelace")).toBeVisible();
  expect(screen.getByText(interview.title)).toBeVisible();
});

it("aborts stale history queries and ignores even a late 404 after a newer query succeeds", async () => {
  const stale = deferred();
  respond = (request) => request.history
    ? request.limit === 25 ? stale.promise : history(request, [{ ...interview, title: "Current interview" }])
    : account();
  render(<App />);
  await screen.findByText("Loading interview history…");
  await waitFor(() => expect(historyCalls()).toHaveLength(1));
  const original = historyCalls()[0];
  expect(original.limit).toBe(25);
  fireEvent.change(screen.getByLabelText("Interviews per page"), { target: { value: "10" } });
  await screen.findByText("Current interview");
  expect(original.signal.aborted).toBe(true);
  await act(async () => stale.resolve(json({}, 404)));
  expect(screen.getByText("Current interview")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "User Not Found" })).toBeNull();
  expect(detailCalls()).toHaveLength(1);
});

it("does not show the previous history page when the new query fails", async () => {
  respond = (request) => !request.history ? account()
    : request.page === 1 ? history(request) : json({}, 503);
  render(<App />);
  await screen.findByText(interview.title);
  fireEvent.click(button("Next"));
  expect(await screen.findByText("Could not load interview history.")).toBeVisible();
  expect(screen.queryByText(interview.title)).toBeNull();
  expect(screen.getByText("Ada Lovelace")).toBeVisible();
  respond = (request) => history(request, [{ ...interview, title: "Second page interview" }]);
  fireEvent.click(button("Retry interview history"));
  await screen.findByText("Second page interview");
  expect(historyCalls().map(({ page }) => page)).toEqual([1, 2, 2]);
  expect(detailCalls()).toHaveLength(1);
});

it("clears the prior user's data and ignores responses from both outgoing requests", async () => {
  const priorOverview = deferred();
  const priorHistory = deferred();
  render(<App />);
  await screen.findByText(interview.title);
  await screen.findByText("Ada Lovelace");
  respond = (request) => request.history ? priorHistory.promise : priorOverview.promise;
  fireEvent.click(button("Refresh account overview"));
  fireEvent.click(button("Refresh interview history"));
  const pending = requests.slice(-2);
  const next = deferred();
  respond = (request) => request.history ? history(request, [], 0) : next.promise;
  await act(async () => visit(otherId));
  expect(screen.queryByText("Ada Lovelace")).toBeNull();
  expect(screen.queryByText(interview.title)).toBeNull();
  expect(pending.every(({ signal }) => signal.aborted)).toBe(true);
  await act(async () => {
    priorOverview.resolve(account(id, { name: "Late profile" }));
    priorHistory.resolve(json({}, 404));
    next.resolve(account(otherId, { name: "Current profile" }));
  });
  expect(screen.getByText("Current profile")).toBeVisible();
  expect(screen.queryByText("Late profile")).toBeNull();
  expect(screen.queryByRole("heading", { name: "User Not Found" })).toBeNull();
});

it.each([true, false])("clears both sections on a refresh 404 from history=%s", async (missingFromHistory) => {
  render(<App />);
  await screen.findByText("Ada Lovelace");
  await screen.findByText(interview.title);
  const pending = deferred();
  respond = (request) => request.history === missingFromHistory ? json({ message: "private" }, 404) : pending.promise;
  fireEvent.click(button(missingFromHistory ? "Refresh account overview" : "Refresh interview history"));
  const abandoned = requests.at(-1);
  fireEvent.click(button(missingFromHistory ? "Refresh interview history" : "Refresh account overview"));
  expect(await screen.findByRole("heading", { name: "User Not Found" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Back to Users" })).toHaveAttribute("href", "/admin/users");
  expect(abandoned.signal.aborted).toBe(true);
  await act(async () => pending.resolve(abandoned.history ? history(abandoned) : account()));
  expect(screen.queryByText("Ada Lovelace")).toBeNull();
  expect(screen.queryByText(interview.title)).toBeNull();
  expect(requests).toHaveLength(4);
});

it.each([[401, "Sign in to PrepX"], [403, "Access Denied"]])("clears protected details after HTTP %i", async (status, heading) => {
  render(<App />);
  await screen.findByText("Ada Lovelace");
  await screen.findByText(interview.title);
  respond = () => json({}, status);
  fireEvent.click(button("Refresh interview history"));
  expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
  expect(screen.queryByText("Ada Lovelace")).toBeNull();
  expect(screen.queryByText(interview.title)).toBeNull();
  expect(requests).toHaveLength(3);
});

it("aborts pending work and removes protected results when the session is replaced", async () => {
  render(<App />);
  await screen.findByText("Ada Lovelace");
  await screen.findByText(interview.title);
  const abandoned = deferred();
  respond = (request) => request.bearer === `Bearer ${token}` ? abandoned.promise
    : request.history ? history(request, [], 0) : account(id, { name: "Replacement session profile" });
  fireEvent.click(button("Refresh account overview"));
  fireEvent.click(button("Refresh interview history"));
  const pending = requests.slice(-2);
  await act(async () => {
    localStorage.setItem("token", replacement);
    window.dispatchEvent(new StorageEvent("storage", { key: "token", oldValue: token, newValue: replacement, storageArea: localStorage }));
  });
  expect(await screen.findByText("Replacement session profile")).toBeVisible();
  await act(async () => abandoned.resolve(account(id, { name: "Late private profile" })));
  expect(pending.every(({ signal }) => signal.aborted)).toBe(true);
  expect(screen.queryByText("Ada Lovelace")).toBeNull();
  expect(screen.queryByText(interview.title)).toBeNull();
  expect(screen.queryByText("Late private profile")).toBeNull();
  await waitFor(() => expect(requests.slice(-2).every(({ bearer }) => bearer === `Bearer ${replacement}`)).toBe(true));
});

it.each([
  ["disabled release", {}, false, id],
  ["administrator", { role: "admin" }, true, id],
  ["unsupported role", { role: null }, true, id],
  ["own profile", {}, true, admin.id],
  ["malformed state", { accountStatus: "unknown", accountStatusVersion: null }, true, id],
])("does not offer actions for %s", async (label, fields, enabled, target) => {
  window.history.replaceState({}, "", path(target));
  respond = (request) => request.history ? history(request) : account(target, fields, {}, enabled);
  render(<App />);
  await screen.findByText("Ada Lovelace");
  expect(screen.queryByRole("button", { name: "Suspend User" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reactivate User" })).toBeNull();
  if (!enabled) expect(screen.getByText("Account management actions are unavailable in this release.")).toBeVisible();
  if (label === "malformed state") expect(overview().getByText("Account status").nextElementSibling).toHaveTextContent("Unavailable");
});

it("validates an accessible confirmation, prevents duplicates, refreshes overview and preserves history", async () => {
  let suspended = false;
  respond = (request) => request.history ? history(request, [{ ...interview, title: `Interview page ${request.page}` }])
    : account(id, suspended ? { accountStatus: "suspended", accountStatusVersion: 1, accountStatusChangedAt: date } : {}, {}, true);
  listUsers = (params) => success({
    users: [{ id, name: "Ada Lovelace", email: "ada@example.test", role: "user", createdAt: date,
      accountStatus: suspended ? "suspended" : "active" }],
    pagination: { page: Number(params.get("page")), limit: Number(params.get("limit")), totalRecords: 1, totalPages: 1 },
  });
  const verification = deferred();
  mutate = (request) => {
    if (request.action === "account-status/step-up") return verification.promise;
    suspended = true;
    return receipt(request);
  };
  render(<App />);
  await screen.findByText("Interview page 1");
  fireEvent.click(button("Next"));
  await screen.findByText("Interview page 2");
  await openSuspension();
  const modal = screen.getByRole("dialog", { name: "Suspend User" });
  expect(modal).toHaveAccessibleDescription(/revokes existing sessions/);
  expect(within(modal).getByText(/ada@example.test/)).toBeVisible();
  expect(screen.getByLabelText(nameReason)).toHaveFocus();
  fireEvent.click(button("Confirm suspension"));
  expect(within(modal).getByRole("alert")).toHaveTextContent("Enter a reason");
  expect(mutations).toHaveLength(0);
  setInput(nameReason, "  Reviewed account 🛡  ");
  setInput(namePassword, "synthetic administrator password");
  const confirm = button("Confirm suspension");
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(mutations).toHaveLength(1);
  expect(screen.getByLabelText(namePassword)).toHaveValue("");
  expect(confirm).toBeDisabled();
  expect(mutations[0]).toMatchObject({ bearer: `Bearer ${token}`, proof: null, body: {
    password: "synthetic administrator password", action: "suspend", reason: "Reviewed account 🛡", expectedVersion: 0,
  } });
  await act(async () => verification.resolve(stepUp()));
  expect(await screen.findByText("User suspension confirmed.")).toHaveFocus();
  expect(await screen.findByRole("button", { name: "Reactivate User" })).toBeVisible();
  expect(overview().getByText("Suspended")).toBeVisible();
  expect(overview().getByText("Last account status change").nextElementSibling.firstChild).toHaveAttribute("datetime", date);
  expect(mutations[1]).toMatchObject({ key: mutations[0].key, proof, body: {
    reason: "Reviewed account 🛡", expectedVersion: 0, confirm: true,
  } });
  expect(historyCalls().map(({ page }) => page)).toEqual([1, 2]);
  expect(screen.getByText("Interview page 2")).toBeVisible();
  expect(JSON.stringify(window.history.state)).not.toContain(proof);
  expect(JSON.stringify(localStorage)).not.toContain("synthetic administrator password");
  fireEvent.click(screen.getByRole("link", { name: "Back to Users" }));
  expect(await screen.findByText("Suspended")).toBeVisible();
});

it("requires explicit fresh reauthentication after wrong password or expired proof with the same operation", async () => {
  respond = (request) => request.history ? history(request) : account(id, {}, {}, true);
  mutate = (request) => {
    if (mutations.length === 1) return failed(422, "REAUTH_FAILED");
    if (request.action === "account-status/step-up") return stepUp();
    return mutations.length === 3 ? failed(428, "REAUTH_REQUIRED") : receipt(request);
  };
  render(<App />);
  await openSuspension();
  setInput(nameReason, "Reviewed");
  setInput(namePassword, "incorrect");
  fireEvent.click(button("Confirm suspension"));
  expect(await screen.findByText(/password was incorrect/)).toBeVisible();
  expect(screen.getByLabelText(namePassword)).toHaveValue("");
  expect(localStorage.getItem("token")).toBe(token);
  setInput(namePassword, "correct");
  fireEvent.click(button("Confirm suspension"));
  expect(await screen.findByText(/Reauthentication expired/)).toBeVisible();
  expect(mutations).toHaveLength(3);
  setInput(namePassword, "correct again");
  fireEvent.click(button("Confirm suspension"));
  expect(await screen.findByText("User suspension confirmed.")).toBeVisible();
  expect(mutations).toHaveLength(5);
  expect(new Set(mutations.map(({ key }) => key)).size).toBe(1);
});

it("refreshes on a status conflict and requires a new confirmation with the refreshed version", async () => {
  let conflict = false;
  respond = (request) => request.history ? history(request)
    : account(id, conflict ? { accountStatus: "suspended", accountStatusVersion: 4, accountStatusChangedAt: date } : {}, {}, true);
  mutate = (request) => {
    if (request.action === "account-status/step-up") return stepUp();
    if (request.action === "suspend") {
      conflict = true;
      return failed(409, "STATUS_CONFLICT");
    }
    return failed(429, "RATE_LIMITED");
  };
  render(<App />);
  await openSuspension();
  setInput(nameReason, "Reviewed");
  setInput(namePassword, "test password");
  fireEvent.click(button("Confirm suspension"));
  expect(await screen.findByText(/Review the refreshed account/)).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Reactivate User" }));
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(/fresh sign-in/);
  setInput(nameReason, "New review");
  setInput(namePassword, "test password");
  fireEvent.click(button("Confirm reactivation"));
  expect(await screen.findByText(/Too many attempts/)).toBeVisible();
  expect(mutations).toHaveLength(4);
  expect(mutations[3].key).not.toBe(mutations[1].key);
  expect(mutations[3].body).toEqual({ reason: "New review", expectedVersion: 4, confirm: true });
});

it("retains the original payload for explicit reconciliation even after closing the dialog", async () => {
  let observedSuspended = false;
  respond = (request) => request.history ? history(request) : account(id, observedSuspended
    ? { accountStatus: "suspended", accountStatusVersion: 1, accountStatusChangedAt: date } : {}, {}, true);
  mutate = (request) => request.action === "account-status/step-up" ? stepUp()
    : mutations.length === 2 ? failed(503, "OUTCOME_UNKNOWN") : receipt(request, true);
  render(<App />);
  await openSuspension();
  setInput(nameReason, "Reviewed");
  setInput(namePassword, "test password");
  fireEvent.click(button("Confirm suspension"));
  expect(await screen.findByText(/may have committed/)).toBeVisible();
  expect(mutations).toHaveLength(2);
  fireEvent.click(button("Close"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("Reconcile account status")).toHaveFocus();
  observedSuspended = true;
  fireEvent.click(button("Refresh account overview"));
  expect(await overview().findByText("Suspended")).toBeVisible();
  expect(screen.queryByText("User suspension confirmed.")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Reconcile account status" }));
  expect(screen.getByLabelText(nameReason)).toHaveAttribute("readonly");
  expect(screen.getByLabelText(namePassword)).toHaveValue("");
  setInput(namePassword, "fresh reauthentication");
  fireEvent.click(button("Reconcile original request"));
  expect(await screen.findByText("User suspension confirmed.")).toBeVisible();
  expect(mutations).toHaveLength(4);
  expect(mutations[3].key).toBe(mutations[1].key);
  expect(mutations[3].body).toEqual(mutations[1].body);
});

it.each(["cancel", "navigate", "replace", "logout"])("clears the password and rejects late proof after %s", async (exit) => {
  respond = (request) => request.history ? history(request) : account(request.target, {}, {}, true);
  const waiting = deferred();
  mutate = () => waiting.promise;
  render(<App />);
  await openSuspension();
  setInput(nameReason, "Reviewed");
  setInput(namePassword, "private value");
  const field = screen.getByLabelText(namePassword);
  fireEvent.click(button("Confirm suspension"));
  expect(mutations).toHaveLength(1);
  await act(async () => {
    if (exit === "cancel") screen.getByRole("dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
    else if (exit === "navigate") visit(otherId);
    else {
      const value = exit === "replace" ? replacement : null;
      if (value === null) localStorage.removeItem("token");
      else localStorage.setItem("token", value);
      window.dispatchEvent(new StorageEvent("storage", { key: "token", oldValue: token, newValue: value, storageArea: localStorage }));
    }
  });
  expect(field).toHaveValue("");
  expect(mutations[0].signal.aborted).toBe(true);
  await act(async () => waiting.resolve(stepUp()));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mutations).toHaveLength(1);
  if (exit === "cancel") expect(button("Suspend User")).toHaveFocus();
});
