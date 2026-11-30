import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "../contexts/AuthContext.jsx";
import { getAdminUserDetails, getAdminUserInterviews } from "./adminUserDetailsService.js";
import { AuthenticatedRequestError } from "./authenticatedRequest.js";

const id = "507f1f77bcf86cd799439011";
const url = `http://localhost:5000/api/admin/users/${id}`;
const date = "2026-01-02T03:04:05.000Z";
const profile = { id, name: "Ada", email: "ada@example.test", role: "admin", createdAt: date,
  accountStatus: "active", accountStatusVersion: 0, accountStatusChangedAt: null };
const row = { id, title: "Systems", category: "technical", difficulty: "Advanced",
  practiceStatus: "completed", createdAt: date, attemptCount: 2 };

function details() {
  return {
    user: { ...profile, skills: [], experience: 0, targetRole: "" },
    accountManagementAvailable: false,
    interviews: { total: 2, completed: 1, pending: 1 },
    attempts: { total: 4, completed: 2, inProgress: 1, unknownStatus: 1 },
    evaluations: { status: { "not-requested": 0, pending: 0, completed: 1, failed: 0, unknown: 1 },
      averageScore: 0, scoredAttempts: 1 },
  };
}

function history({ page = 1, limit = 25, rows = [row], totalRecords = rows.length } = {}) {
  return { interviews: rows, pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) } };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const envelope = (data) => ({ success: true, data });
const endpoints = [
  ["details", getAdminUserDetails, url, details],
  ["history", getAdminUserInterviews, `${url}/interviews`, history],
];

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe.each(endpoints)("%s request", (_name, read, destination, data) => {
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

  it("uses one GET with the supplied signal and accepts uppercase request IDs", async () => {
    capability.fetch.mockResolvedValue(json(envelope(data())));
    const { signal } = new AbortController();
    await expect(read(id.toUpperCase(), { capability, signal })).resolves.toEqual(data());
    expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(
      destination.replace(id, id.toUpperCase()), { method: "GET", signal },
    );
  });

  it.each([null, 42, "", id.slice(1), `${id}\n`, `${id.slice(1)}\n`, `${id}?page=1`, "/" + id, "z".repeat(24)])(
    "rejects malformed ID %j before dispatch", async (badId) => {
      await expect(read(badId, { capability })).rejects.toMatchObject({ category: "invalid-request-options" });
      expect(capability.fetch).not.toHaveBeenCalled();
    },
  );

  it("rejects missing, inherited, invalid, and stale capabilities", async () => {
    for (const options of [undefined, {}, { capability: null }, Object.create({ capability })]) {
      await expect(read(id, options)).rejects.toMatchObject({ category: "missing-capability" });
    }
    await expect(read(id, { capability: { fetch: capability.fetch } }))
      .rejects.toMatchObject({ category: "invalid-capability" });
    capability.isCurrent.mockReturnValue(false);
    await expect(read(id, { capability })).rejects.toMatchObject({ category: "stale-session" });
    expect(capability.fetch).not.toHaveBeenCalled();
  });

  it("rejects cancellation during body reading and before dispatch", async () => {
    const controller = new AbortController();
    capability.fetch.mockResolvedValue({
      status: 200, ok: true,
      async text() {
        controller.abort();
        return JSON.stringify(envelope(data()));
      },
    });
    for (let call = 0; call < 2; call++) {
      await expect(read(id, { capability, signal: controller.signal })).rejects.toMatchObject({ category: "cancelled" });
    }
    expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(destination, { method: "GET", signal: controller.signal });
  });

  it.each([
    [201, () => envelope(data())], [200, () => ({ success: false, data: data() })],
    [200, () => ({ ...envelope(data()), token: "private" })],
    [200, () => envelope({ ...data(), rawAnswers: ["private"] })],
    [200, () => ({ success: true })], [200, () => null],
  ])("rejects a malformed envelope at HTTP %i", async (status, body) => {
    capability.fetch.mockResolvedValue(json(body(), status));
    const error = await read(id, { capability }).catch((caught) => caught);
    expect(error).toBeInstanceOf(AuthenticatedRequestError);
    expect(error).toMatchObject({ category: "malformed-response", status });
    expect(error).not.toHaveProperty("data");
    expect(capability.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("details validation", () => {
  it("accepts nullable legacy fields and zero counts", async () => {
    const data = details();
    for (const key of Object.keys(data.user)) {
      if (key !== "id") data.user[key] = null;
    }
    data.user.accountStatus = "unknown";
    data.interviews = { total: 0, completed: 0, pending: 0 };
    data.attempts = { total: 0, completed: 0, inProgress: 0, unknownStatus: 0 };
    for (const key of Object.keys(data.evaluations.status)) data.evaluations.status[key] = 0;
    data.evaluations.averageScore = null;
    data.evaluations.scoredAttempts = 0;
    const capability = { fetch: vi.fn().mockResolvedValue(json(envelope(data))), isCurrent: () => true };
    await expect(getAdminUserDetails(id, { capability })).resolves.toEqual(data);
  });

  it.each([{ page: 1 }, { limit: 25 }, { path: "/elsewhere" }, { method: "POST" }])(
    "rejects unsupported options %j", async (options) => {
      const capability = { fetch: vi.fn(), isCurrent: () => true };
      await expect(getAdminUserDetails(id, { capability, ...options }))
        .rejects.toMatchObject({ category: "invalid-request-options" });
      expect(capability.fetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["mismatched ID", (d) => { d.user.id = "0".repeat(24); }],
    ["null ID", (d) => { d.user.id = null; }],
    ["extra user field", (d) => { d.user.password = "private"; }],
    ["invalid skills", (d) => { d.user.skills = [null]; }],
    ["invalid experience", (d) => { d.user.experience = -1; }],
    ["invalid timestamp", (d) => { d.user.createdAt = "2026-02-30T00:00:00.000Z"; }],
    ["unknown with an eligible version", (d) => { d.user.accountStatus = "unknown"; }],
    ["suspended without a transition", (d) => { d.user.accountStatus = "suspended"; }],
    ["invalid availability", (d) => { d.accountManagementAvailable = "true"; }],
    ["inconsistent interview counts", (d) => { d.interviews.pending = 2; }],
    ["negative count", (d) => { d.interviews.completed = -1; }],
    ["unsafe count", (d) => { d.attempts.total = Number.MAX_SAFE_INTEGER + 1; }],
    ["inconsistent attempt counts", (d) => { d.attempts.unknownStatus = 0; }],
    ["inconsistent evaluation counts", (d) => { d.evaluations.status.unknown = 0; }],
    ["extra evaluation field", (d) => { d.evaluations.prompt = "private"; }],
    ["too many scored attempts", (d) => { d.evaluations.scoredAttempts = 2; }],
    ["missing average with scored attempts", (d) => { d.evaluations.averageScore = null; }],
    ["average with no scored attempts", (d) => { d.evaluations.scoredAttempts = 0; }],
    ["out-of-range average", (d) => { d.evaluations.averageScore = 101; }],
  ])("rejects %s", async (_name, change) => {
    const data = details();
    change(data);
    const capability = { fetch: vi.fn().mockResolvedValue(json(envelope(data))), isCurrent: () => true };
    await expect(getAdminUserDetails(id, { capability })).rejects.toMatchObject({
      category: "malformed-response", status: 200,
    });
  });
});

describe("history validation", () => {
  const legacy = { id: null, title: null, category: null, difficulty: null, practiceStatus: "scheduled",
    createdAt: null, attemptCount: 0 };
  it.each([
    [{}, history(), ""],
    [{ page: 2, limit: 10 }, history({ page: 2, limit: 10, rows: [legacy], totalRecords: 0 }), "?page=2&limit=10"],
    [{ limit: 2 }, history({ limit: 2, rows: [], totalRecords: 25 }), "?limit=2"],
    [{ page: 101, limit: 100 }, history({ page: 101, limit: 100, rows: [], totalRecords: 1 }), "?page=101&limit=100"],
    [{ page: 10001, limit: 1 }, history({ page: 10001, limit: 1, rows: [] }), "?page=10001&limit=1"],
    [{ page: 2 }, history({ page: 2, rows: [{ ...row, practiceStatus: "in-progress" }] }), "?page=2"],
  ])("validates and serializes options %j", async (options, data, query) => {
    const capability = { fetch: vi.fn().mockResolvedValue(json(envelope(data))), isCurrent: () => true };
    await expect(getAdminUserInterviews(id, { capability, ...options })).resolves.toEqual(data);
    expect(capability.fetch).toHaveBeenCalledExactlyOnceWith(`${url}/interviews${query}`, {
      method: "GET", signal: undefined,
    });
  });

  it.each([
    { page: 0 }, { page: "2" }, { page: 1.5 }, { page: 402 }, { page: Number.MAX_SAFE_INTEGER + 1 },
    { limit: 0 }, { limit: 101 }, { limit: null }, { limit: [10] }, { page: 102, limit: 100 },
    { sortBy: "title" }, { query: { page: 1 } },
  ])("rejects invalid options %j before dispatch", async (options) => {
    const capability = { fetch: vi.fn(), isCurrent: () => true };
    await expect(getAdminUserInterviews(id, { capability, ...options }))
      .rejects.toMatchObject({ category: "invalid-request-options" });
    expect(capability.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["missing row field", (d) => { delete d.interviews[0].id; }],
    ["extra row field", (d) => { d.interviews[0].answers = ["private"]; }],
    ["invalid row ID", (d) => { d.interviews[0].id = id.toUpperCase(); }],
    ["invalid title", (d) => { d.interviews[0].title = " "; }],
    ["invalid category", (d) => { d.interviews[0].category = {}; }],
    ["invalid difficulty", (d) => { d.interviews[0].difficulty = "expert"; }],
    ["invalid practice status", (d) => { d.interviews[0].practiceStatus = null; }],
    ["invalid attempt count", (d) => { d.interviews[0].attemptCount = 0.5; }],
    ["too many rows", (d) => { d.interviews = Array(26).fill(row); }],
    ["wrong page", (d) => { d.pagination.page = 2; }],
    ["wrong limit", (d) => { d.pagination.limit = 1; }],
    ["invalid total records", (d) => { d.pagination.totalRecords = -1; }],
    ["wrong total pages", (d) => { d.pagination.totalPages = 2; }],
  ])("rejects %s", async (_name, change) => {
    const data = structuredClone(history());
    change(data);
    const capability = { fetch: vi.fn().mockResolvedValue(json(envelope(data))), isCurrent: () => true };
    await expect(getAdminUserInterviews(id, { capability })).rejects.toMatchObject({
      category: "malformed-response", status: 200,
    });
  });
});

describe.each(endpoints)("%s with AuthProvider", (_name, read, destination, data) => {
  async function verifyAdmin(transport) {
    localStorage.setItem("token", "synthetic-admin-session");
    fetch.mockImplementation(async (requestedUrl, options) => {
      if (requestedUrl === "http://localhost:5000/api/auth/profile") return json({ success: true, user: profile });
      if (requestedUrl === "http://localhost:5000/api/admin/me") return json(envelope({ userId: id, role: "admin" }));
      if (requestedUrl === destination) return transport(options);
      throw new Error("Unexpected request");
    });
    const { result } = renderHook(useAuth, { wrapper: AuthProviderWrapper });
    await waitFor(() => expect(result.current.session.status).toBe("authenticated"));
    await act(async () => { await result.current.verifyAdmin(); });
    const capability = result.current.captureAuthenticatedRequest({ administrator: true });
    expect(capability?.isCurrent()).toBe(true);
    fetch.mockClear();
    return { result, capability };
  }

  function AuthProviderWrapper({ children }) {
    return createElement(AuthProvider, null, children);
  }

  it("permits the verified administrator capability and blocks personal capability transport", async () => {
    const { result, capability } = await verifyAdmin(() => json(envelope(data())));
    await expect(read(id, { capability: result.current.captureAuthenticatedRequest() }))
      .rejects.toMatchObject({ category: "invalid-destination" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(read(id, { capability })).resolves.toEqual(data());
    expect(fetch).toHaveBeenCalledExactlyOnceWith(destination, expect.objectContaining({ method: "GET", redirect: "error" }));
    expect(fetch.mock.calls[0][1].headers.get("Authorization")).toBe("Bearer synthetic-admin-session");
  });

  it.each([
    [400, "http-error"], [401, "unauthorized"], [403, "forbidden"], [404, "http-error"],
    [500, "http-error"], [503, "http-error"],
  ])("handles HTTP %i safely without retrying", async (status, category) => {
    const { result, capability } = await verifyAdmin(() => json({ success: false, message: "private" }, status));
    await act(async () => {
      const error = await read(id, { capability }).catch((caught) => caught);
      expect(error).toMatchObject({ category, status });
      expect(error.message).not.toContain("private");
      expect(error).not.toHaveProperty("data");
    });
    expect(result.current.session.status).toBe(status === 401 ? "unauthenticated" : "authenticated");
    if (status === 403) expect(result.current.administrator.status).toBe("denied");
    if (status === 401 || status === 403) {
      await expect(read(id, { capability })).rejects.toMatchObject({ category: "stale-session" });
    } else {
      expect(capability.isCurrent()).toBe(true);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("normalizes network failures without a retry or fallback", async () => {
    const { capability } = await verifyAdmin(() => { throw new Error("private network details"); });
    const error = await read(id, { capability }).catch((caught) => caught);
    expect(error).toMatchObject({ category: "network-error" });
    expect(error.message).not.toContain("private");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("cancels an in-flight provider request without retrying", async () => {
    const { capability } = await verifyAdmin(({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    const controller = new AbortController();
    const request = read(id, { capability, signal: controller.signal });
    expect(fetch).toHaveBeenCalledTimes(1);
    controller.abort();
    await expect(request).rejects.toMatchObject({ category: "cancelled" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
