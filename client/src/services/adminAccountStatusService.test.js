import { describe, expect, it, vi } from "vitest";
import { reactivateAdminUser, stepUpAdminAccount, suspendAdminUser } from "./adminAccountStatusService.js";
import { authenticatedRequest } from "./authenticatedRequest.js";

const target = "b".repeat(24);
const key = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const eventId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const proof = "synthetic.action.proof";
const time = "2026-01-01T00:05:00.000Z";
const options = { idempotencyKey: key, reason: "  Review 🛡  ", expectedVersion: 5 };
const endpoint = `http://localhost:5000/api/admin/users/${target}`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const certificate = { proof, expiresAt: time };
const receipt = { userId: target, previousStatus: "active", accountStatus: "suspended",
  accountStatusVersion: 6, changedAt: time, requestId: key, auditEventId: eventId, replayed: false };

function transport(body, status) {
  return { isCurrent: vi.fn(() => true), fetch: vi.fn().mockResolvedValue(json(body, status)) };
}

describe("administrator account management transport", () => {
  it("binds step-up and both mutations to the capability, signal, operation header and exact body", async () => {
    const signal = new AbortController().signal;
    const capability = transport({ success: true, data: certificate });
    capability.fetch.mockResolvedValueOnce(json({ success: true, data: certificate }))
      .mockResolvedValueOnce(json({ success: true, data: receipt }))
      .mockResolvedValueOnce(json({ success: true, data: { ...receipt, previousStatus: "suspended", accountStatus: "active" } }));
    const common = { ...options, capability, signal };
    await expect(stepUpAdminAccount(target, { ...common, action: "suspend", password: "test password" })).resolves.toEqual(certificate);
    await expect(suspendAdminUser(target, { ...common, proof })).resolves.toEqual(receipt);
    await expect(reactivateAdminUser(target, { ...common, proof })).resolves.toMatchObject({ accountStatus: "active" });
    for (const [i, [path, request]] of capability.fetch.mock.calls.entries()) {
      expect(path).toBe(`${endpoint}/${["account-status/step-up", "suspend", "reactivate"][i]}`);
      expect(request).toMatchObject({ method: "POST", signal });
      expect(request.headers.get("Idempotency-Key")).toBe(key);
      expect(request.headers.get("X-Admin-Reauth")).toBe(i ? proof : null);
      expect(request.headers.get("Content-Type")).toBe("application/json");
      expect(JSON.parse(request.body)).toEqual(i
        ? { reason: "Review 🛡", expectedVersion: 5, confirm: true }
        : { reason: "Review 🛡", expectedVersion: 5, action: "suspend", password: "test password" });
    }
  });

  it.each([
    [422, "REAUTH_FAILED"], [428, "REAUTH_REQUIRED"], [409, "STATUS_CONFLICT"], [409, "TARGET_INELIGIBLE"],
    [409, "IDEMPOTENCY_CONFLICT"], [429, "RATE_LIMITED"], [503, "OUTCOME_UNKNOWN"], [503, "TEMPORARILY_UNAVAILABLE"],
  ])("preserves only the allowlisted %i %s error", async (status, errorCode) => {
    const capability = transport({ success: false, code: errorCode, message: "private error", metadata: "private" }, status);
    const error = await suspendAdminUser(target, { ...options, capability, proof }).catch((value) => value);
    expect(error).toMatchObject({ status, category: "http-error", data: { errorCode } });
    expect(error.data).toEqual({ errorCode });
    expect(error.message).not.toContain("private");
    expect(capability.fetch).toHaveBeenCalledTimes(1);
  });

  it("drops spoofed codes from other endpoints, statuses and envelopes", async () => {
    for (const [destination, status, success] of [
      [`${endpoint}/interviews`, 409, false], [`${endpoint}/suspend`, 503, false], [`${endpoint}/suspend`, 409, true],
    ]) {
      const capability = transport({ success, code: "STATUS_CONFLICT", message: "private" }, status);
      const error = await authenticatedRequest(capability, destination, { method: "POST" }).catch((value) => value);
      expect(error.category).toBe("http-error");
      expect(error.data).toBeUndefined();
    }
  });

  it("rejects malformed input, unrelated receipts, and stale capabilities", async () => {
    const capability = transport({ success: true, data: { ...receipt, accountStatusVersion: 7 } });
    const common = { ...options, capability, proof };
    for (const invalid of [{ reason: "line\nbreak" }, { reason: "🛡".repeat(501) }, { idempotencyKey: "private" }, { expectedVersion: "5" }]) {
      await expect(suspendAdminUser(target, { ...common, ...invalid })).rejects.toMatchObject({ category: "invalid-request-options" });
    }
    expect(capability.fetch).not.toHaveBeenCalled();
    await expect(suspendAdminUser(target, common)).rejects.toMatchObject({ category: "malformed-response" });
    capability.isCurrent.mockReturnValue(false);
    await expect(suspendAdminUser(target, common)).rejects.toMatchObject({ category: "stale-session" });
    expect(capability.fetch).toHaveBeenCalledTimes(1);
  });
});
