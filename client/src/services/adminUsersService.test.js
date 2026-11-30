import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "../contexts/AuthContext.jsx";
import { getAdminUsers } from "./adminUsersService.js";
import { AuthenticatedRequestError } from "./authenticatedRequest.js";

const usersUrl = "http://localhost:5000/api/admin/users";
const user = {
  id: "507f1f77bcf86cd799439011",
  name: "Ada",
  email: "ada@example.test",
  role: "admin",
  createdAt: "2026-01-02T03:04:05.000Z",
  accountStatus: "active",
};
const legacyUser = { id: null, name: null, email: null, role: null, createdAt: null, accountStatus: "unknown" };

function listing(users = [user], { page = 1, limit = 25, totalRecords = users.length } = {}) {
  return { users, pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) } };
}

const envelope = (data = listing()) => ({ success: true, data });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("administrator users service", () => {
  let capability;
  let storage;
  beforeEach(() => {
    capability = { fetch: vi.fn(), isCurrent: vi.fn(() => true) };
    storage = vi.spyOn(Storage.prototype, "getItem");
  });
  afterEach(() => {
    expect(fetch).not.toHaveBeenCalled();
    expect(storage).not.toHaveBeenCalled();
  });

  it("uses backend defaults with exactly one GET to the fixed endpoint", async () => {
    capability.fetch.mockResolvedValue(json(envelope()));
    const { signal } = new AbortController();
    await expect(getAdminUsers({ capability, signal })).resolves.toEqual(listing());
    expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(usersUrl, { method: "GET", signal });
  });

  it.each([
    [{ page: 2, limit: 10 }, "page=2&limit=10"],
    [{ role: "user" }, "role=user"],
    [{ role: "admin" }, "role=admin"],
    [{ search: "  .*[a]+?&role=admin/#% =  " }, "search=.*%5Ba%5D%2B%3F%26role%3Dadmin%2F%23%25+%3D"],
    [{ search: "   " }, ""],
    [{ search: "a".repeat(100) }, "search=" + "a".repeat(100)],
    [{ page: 101, limit: 100, search: "Ada+QA", role: "admin", sortBy: "email", sortOrder: "asc" },
      "page=101&limit=100&search=Ada%2BQA&role=admin&sortBy=email&sortOrder=asc"],
    [{ page: 10001, limit: 1 }, "page=10001&limit=1"],
  ])("serializes %j with only the supplied filters", async (options, query) => {
    const data = listing([], options);
    capability.fetch.mockResolvedValue(json(envelope(data)));
    await expect(getAdminUsers({ capability, ...options })).resolves.toEqual(data);
    expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(
      query ? `${usersUrl}?${query}` : usersUrl, { method: "GET", signal: undefined },
    );
  });

  it.each(["createdAt", "name", "email", "role"].flatMap((field) =>
    ["asc", "desc"].map((direction) => [field, direction]),
  ))("accepts %s sorting in %s order", async (sortBy, sortOrder) => {
    capability.fetch.mockResolvedValue(json(envelope()));
    await getAdminUsers({ capability, sortBy, sortOrder });
    expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(
      `${usersUrl}?sortBy=${sortBy}&sortOrder=${sortOrder}`, { method: "GET", signal: undefined },
    );
  });

  it.each([
    { page: 0 }, { page: 1.5 }, { page: "1" }, { page: Number.MAX_SAFE_INTEGER + 1 },
    { limit: 0 }, { limit: 101 }, { limit: [1, 2] }, { limit: null }, { page: 102, limit: 100 },
    { page: 402 }, { search: " ".repeat(101) }, { search: "\0" }, { search: { $regex: "." } },
    { role: "owner" }, { role: "" }, { sortBy: "_id" }, { sortOrder: "ASC" },
    { "role[$ne]": "admin" }, { "page[]": 1 }, { url: "https://example.test" }, { method: "POST" },
  ].map((options) => [options]))("rejects invalid options %j before dispatch", async (options) => {
    await expect(getAdminUsers({ capability, ...options }))
      .rejects.toMatchObject({ category: "invalid-request-options" });
    expect(capability.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["zero totals", listing([])],
    ["out-of-range page", listing([], { page: 5, totalRecords: 2 })],
    ["nullable legacy fields", listing([legacyUser, { ...user, email: null, createdAt: null }])],
    ["rows inserted after the count", listing([user], { page: 2, totalRecords: 0 })],
    ["rows removed after the count", listing([], { totalRecords: 25 })],
  ])("preserves %s", async (_label, data) => {
    capability.fetch.mockResolvedValue(json(envelope(data)));
    await expect(getAdminUsers({ capability, page: data.pagination.page })).resolves.toEqual(data);
    expect(capability.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["false success", (body) => { body.success = false; }],
    ["extra envelope key", (body) => { body.token = "private"; }],
    ["extra payload key", ({ data }) => { data.private = true; }],
    ["invalid users array", ({ data }) => { data.users = {}; }],
    ["missing row field", ({ data }) => { delete data.users[0].id; }],
    ["extra row field", ({ data }) => { data.users[0].password = "private"; }],
    ["invalid id", ({ data }) => { data.users[0].id = "private"; }],
    ["blank name", ({ data }) => { data.users[0].name = " "; }],
    ["invalid email", ({ data }) => { data.users[0].email = "private"; }],
    ["invalid role", ({ data }) => { data.users[0].role = "owner"; }],
    ["invalid date", ({ data }) => { data.users[0].createdAt = "2026-02-30T03:04:05.000Z"; }],
    ["noncanonical date", ({ data }) => { data.users[0].createdAt = "2026-01-02T03:04:05Z"; }],
    ["wrong page", ({ data }) => { data.pagination.page = 2; }],
    ["wrong limit", ({ data }) => { data.pagination.limit = "25"; }],
    ["invalid total count", ({ data }) => { data.pagination.totalRecords = -1; }],
    ["unsafe total count", ({ data }) => { data.pagination.totalRecords = Number.MAX_SAFE_INTEGER + 1; }],
    ["inconsistent page count", ({ data }) => { data.pagination.totalPages = 0; }],
    ["too many rows", ({ data }) => { data.users = Array(26).fill(user); }],
  ])("rejects %s with a safe malformed-response error", async (_label, change) => {
    const body = structuredClone(envelope());
    change(body);
    capability.fetch.mockResolvedValue(json(body));
    const error = await getAdminUsers({ capability }).catch((caught) => caught);
    expect(error).toBeInstanceOf(AuthenticatedRequestError);
    expect(error).toMatchObject({ category: "malformed-response", status: 200 });
    expect(error).not.toHaveProperty("data");
    expect(capability.fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects missing, inherited, invalid, and stale capabilities before transport", async () => {
    for (const options of [undefined, null, {}, { capability: null }, Object.create({ capability })]) {
      await expect(getAdminUsers(options)).rejects.toMatchObject({ category: "missing-capability" });
    }
    await expect(getAdminUsers({ capability: { fetch: capability.fetch } }))
      .rejects.toMatchObject({ category: "invalid-capability" });
    capability.isCurrent.mockReturnValue(false);
    await expect(getAdminUsers({ capability })).rejects.toMatchObject({ category: "stale-session" });
    expect(capability.fetch).not.toHaveBeenCalled();
  });

  it("cancels before dispatch and discards a response cancelled during body consumption", async () => {
    const controller = new AbortController();
    capability.fetch.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => {
        controller.abort();
        return JSON.stringify(envelope());
      },
    });
    const options = { capability, signal: controller.signal };
    await expect(getAdminUsers(options)).rejects.toMatchObject({ category: "cancelled" });
    await expect(getAdminUsers(options)).rejects.toMatchObject({ category: "cancelled" });
    expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(usersUrl, { method: "GET", signal: controller.signal });
  });

  it.each([400, 500, 503])("returns a safe HTTP %i error without retries", async (status) => {
    capability.fetch.mockResolvedValue(json({ success: false, message: "private" }, status));
    const error = await getAdminUsers({ capability }).catch((caught) => caught);
    expect(error).toMatchObject({ category: "http-error", status, message: "The authenticated request failed." });
    expect(error).not.toHaveProperty("data");
    expect(capability.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [201, JSON.stringify(envelope())],
    [200, "private invalid JSON"],
  ])("rejects an invalid successful response with HTTP %i", async (status, body) => {
    capability.fetch.mockResolvedValue(new Response(body, { status }));
    await expect(getAdminUsers({ capability })).rejects.toMatchObject({ category: "malformed-response", status });
    expect(capability.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("administrator users service with AuthProvider", () => {
  function Provider({ children }) {
    return createElement(AuthProvider, null, children);
  }

  async function verifyAdmin(listingTransport) {
    localStorage.setItem("token", "synthetic-admin-session");
    fetch.mockImplementation(async (url, options) => {
      if (url === "http://localhost:5000/api/auth/profile") return json({ success: true, user });
      if (url === "http://localhost:5000/api/admin/me") {
        return json({ success: true, data: { userId: user.id, role: "admin" } });
      }
      if (url === usersUrl || url.startsWith(`${usersUrl}?`)) return listingTransport(url, options);
      throw new Error("Unexpected request");
    });
    const { result } = renderHook(useAuth, { wrapper: Provider });
    await waitFor(() => expect(result.current.session.status).toBe("authenticated"));
    await act(async () => { await result.current.verifyAdmin(); });
    const capability = result.current.captureAuthenticatedRequest({ administrator: true });
    expect(capability?.isCurrent()).toBe(true);
    fetch.mockClear();
    return { result, capability };
  }

  it("dispatches through the verified admin capability and rejects the personal capability", async () => {
    const data = listing([], { page: 2 });
    const { result, capability } = await verifyAdmin(() => json(envelope(data)));
    const personal = result.current.captureAuthenticatedRequest();
    await expect(getAdminUsers({ capability: personal, page: 2 }))
      .rejects.toMatchObject({ category: "invalid-destination" });
    expect(fetch).not.toHaveBeenCalled();

    const { signal } = new AbortController();
    await expect(getAdminUsers({ capability, page: 2, signal })).resolves.toEqual(data);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`${usersUrl}?page=2`, expect.objectContaining({
      method: "GET", signal, redirect: "error",
    }));
    expect(fetch.mock.calls[0][1].headers.get("Authorization")).toBe("Bearer synthetic-admin-session");
  });

  it.each([
    [401, "unauthorized", "unauthenticated"],
    [403, "forbidden", "authenticated"],
  ])("preserves provider-managed HTTP %i invalidation and prevents capability reuse", async (status, category, sessionStatus) => {
    const { result, capability } = await verifyAdmin(() => json({ message: "private" }, status));
    await act(async () => {
      const error = await getAdminUsers({ capability }).catch((caught) => caught);
      expect(error).toMatchObject({ category, status });
      expect(error.message).not.toContain("private");
      expect(error).not.toHaveProperty("data");
    });
    expect(result.current.session.status).toBe(sessionStatus);
    if (status === 403) expect(result.current.administrator.status).toBe("denied");
    await expect(getAdminUsers({ capability })).rejects.toMatchObject({ category: "stale-session" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("normalizes a transport failure without a fallback or retry", async () => {
    const { capability } = await verifyAdmin(() => { throw new Error("private network details"); });
    const error = await getAdminUsers({ capability }).catch((caught) => caught);
    expect(error).toMatchObject({ category: "network-error" });
    expect(error.message).not.toContain("private");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("cancels an in-flight provider request without retrying", async () => {
    const { capability } = await verifyAdmin((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    const controller = new AbortController();
    const request = getAdminUsers({ capability, signal: controller.signal });
    expect(fetch).toHaveBeenCalledTimes(1);
    controller.abort();
    await expect(request).rejects.toMatchObject({ category: "cancelled" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
