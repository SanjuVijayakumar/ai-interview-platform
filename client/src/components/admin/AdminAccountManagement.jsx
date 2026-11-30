import { useLayoutEffect, useRef, useState } from "react";
import {
  normalizeAccountReason, reactivateAdminUser, stepUpAdminAccount, suspendAdminUser,
} from "../../services/adminAccountStatusService.js";

const button = "theme-secondary-button theme-focus-ring min-h-11 rounded-xl border px-4 py-2 text-sm font-semibold disabled:opacity-60";
const field = "theme-input theme-focus-ring mt-1 w-full rounded-xl border px-3 py-2";
const uncertainCopy = "This action may have committed. Reconcile using the original request before starting another action.";
const actionCopy = {
  suspend: {
    label: "Suspend User",
    impact: "Suspension revokes existing sessions and prevents the user from signing in.",
    success: "User suspension confirmed.",
    submit: suspendAdminUser,
  },
  reactivate: {
    label: "Reactivate User",
    impact: "Reactivation allows a fresh sign-in. Previously revoked sessions remain invalid.",
    success: "User reactivation confirmed.",
    submit: reactivateAdminUser,
  },
};
const errorCopy = {
  REAUTH_FAILED: "The administrator password was incorrect. You can try again.",
  REAUTH_REQUIRED: "Reauthentication expired or is invalid. Enter your password again for this same request.",
  TARGET_INELIGIBLE: "This account is no longer eligible for this action.",
  IDEMPOTENCY_CONFLICT: "The original request could not be matched to this operation.",
  RATE_LIMITED: "Too many attempts. Wait before trying again.",
  TEMPORARILY_UNAVAILABLE: "Account management is temporarily unavailable.",
};
const uncertainCategories = ["network-error", "request-error", "body-read-error", "malformed-response"];

export default function AdminAccountManagement(props) {
  const [origin, setOrigin] = useState(() => ({ capability: props.capability, key: 0 }));
  if (origin.capability !== props.capability) {
    setOrigin({ capability: props.capability, key: origin.key + 1 });
    return null;
  }
  return <AccountManagement key={origin.key} {...props} />;
}

function AccountManagement({ user, available, fresh, actorId, capability, refresh }) {
  const [dialog, setDialog] = useState(null);
  const [reason, setReason] = useState("");
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unresolved, setUnresolved] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const attempt = useRef(null);
  const operation = useRef(null);
  const modal = useRef(null);
  const password = useRef(null);
  const trigger = useRef(null);
  const noticeElement = useRef(null);

  const eligible = user?.role === "user" && actorId && user.id !== actorId &&
    ["active", "suspended"].includes(user.accountStatus) &&
    user.accountStatusVersion < Number.MAX_SAFE_INTEGER;
  const action = user?.accountStatus === "active" ? "suspend" : "reactivate";

  useLayoutEffect(() => () => {
    attempt.current?.controller.abort();
    attempt.current = null;
    operation.current = null;
  }, [capability]);

  useLayoutEffect(() => {
    if (!dialog) return;
    const node = modal.current;
    const opener = trigger.current;
    const passwordInput = password.current;
    node.showModal();
    node.querySelector(dialog.reconcile ? "input" : "textarea")?.focus();
    return () => {
      passwordInput.value = "";
      node.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [dialog]);

  useLayoutEffect(() => {
    if (error && !busy) password.current?.focus();
  }, [error, busy]);

  useLayoutEffect(() => {
    if (notice) noticeElement.current?.focus();
  }, [notice]);

  function open() {
    if (!capability.isCurrent() || !available || !fresh || !eligible) return;
    const saved = operation.current;
    setError("");
    setNotice("");
    setLocked(Boolean(saved));
    setReason(saved?.reason ?? "");
    setDialog({ user, action: saved?.action ?? action, reconcile: unresolved });
  }

  function close(keepOperation = unresolved) {
    const inFlight = attempt.current;
    const keep = keepOperation || inFlight?.stage === "mutation";
    attempt.current = null;
    inFlight?.controller.abort();
    if (password.current) password.current.value = "";
    if (!keep) operation.current = null;
    setUnresolved(Boolean(keep));
    setBusy(false);
    setReason("");
    setError("");
    setDialog(null);
  }

  async function confirm(event) {
    event.preventDefault();
    if (attempt.current || !capability.isCurrent() || !available || !fresh || !eligible) return;
    const normalized = normalizeAccountReason(reason);
    if (!normalized || !password.current.value) {
      setError(!normalized ? "Enter a reason of 1 to 500 characters without control characters." : "Enter your administrator password.");
      return;
    }
    let request = operation.current;
    if (!request) {
      try {
        request = Object.freeze({
          capability, targetId: dialog.user.id, expectedVersion: dialog.user.accountStatusVersion,
          action: dialog.action, reason: normalized, idempotencyKey: crypto.randomUUID(),
        });
      } catch {
        password.current.value = "";
        setError("Secure confirmation is unavailable in this browser.");
        return;
      }
    }
    operation.current = request;
    const controller = new AbortController();
    const current = { controller, stage: "step-up" };
    attempt.current = current;
    const canPublish = () => attempt.current === current && !controller.signal.aborted && request.capability.isCurrent();
    setReason(request.reason);
    setLocked(true);
    setBusy(true);
    setError("");
    const options = {
      capability: request.capability, signal: controller.signal, expectedVersion: request.expectedVersion,
      idempotencyKey: request.idempotencyKey, reason: request.reason,
    };
    try {
      const stepUp = stepUpAdminAccount(request.targetId, { ...options, action: request.action, password: password.current.value });
      password.current.value = "";
      const { proof } = await stepUp;
      if (!canPublish()) return;
      current.stage = "mutation";
      await actionCopy[request.action].submit(request.targetId, { ...options, proof });
      if (!canPublish()) return;
      attempt.current = null;
      close(false);
      setNotice(actionCopy[request.action].success);
      void refresh();
    } catch (failure) {
      if (!canPublish()) return;
      const code = failure?.data?.errorCode;
      if (current.stage === "mutation" && (code === "OUTCOME_UNKNOWN" || uncertainCategories.includes(failure?.category) ||
          (failure?.status >= 500 && code !== "TEMPORARILY_UNAVAILABLE"))) {
        setUnresolved(true);
        setError(uncertainCopy);
      } else if (code === "STATUS_CONFLICT") {
        if (unresolved) {
          setError(uncertainCopy);
        } else {
          attempt.current = null;
          close(false);
          setNotice("Account status or version changed. Review the refreshed account and confirm again.");
        }
        void refresh();
      } else {
        setError(errorCopy[code] ?? "The account management request could not be completed.");
      }
    } finally {
      if (attempt.current === current) {
        attempt.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <>
      {notice && <p ref={noticeElement} tabIndex={-1} role="status" className="theme-text-accent text-sm font-medium">{notice}</p>}
      {user && available === false && <p className="theme-text-secondary text-sm">Account management actions are unavailable in this release.</p>}
      {unresolved && !dialog && <p role="alert" className="theme-text-error text-sm">{uncertainCopy}</p>}
      {available && fresh && eligible && (
        <button type="button" ref={trigger} onClick={open} className={button}>
          {unresolved ? "Reconcile account status" : actionCopy[action].label}
        </button>
      )}
      {dialog && (
        <dialog ref={modal} aria-labelledby="account-status-dialog-title" aria-describedby="account-status-impact"
          className="theme-card-surface theme-text-primary theme-border m-auto w-[calc(100%-2rem)] max-w-lg rounded-2xl border p-6 backdrop:bg-black/65"
          onCancel={(event) => { event.preventDefault(); close(); }}>
          <form noValidate className="space-y-4" onSubmit={confirm}>
            <h3 id="account-status-dialog-title" className="text-xl font-bold">{actionCopy[dialog.action].label}</h3>
            <p className="wrap-anywhere text-sm font-medium">{dialog.user.name ?? "Name unavailable"} · {dialog.user.email ?? "Email unavailable"}</p>
            <p id="account-status-impact" className="theme-text-secondary text-sm">{actionCopy[dialog.action].impact}</p>
            {unresolved && error !== uncertainCopy && <p className="theme-text-error text-sm">{uncertainCopy}</p>}
            <label className="block text-sm font-medium">
              Reason (required)
              <textarea className={field} rows={3} required readOnly={locked} value={reason}
                onChange={(event) => setReason(event.target.value)} />
            </label>
            <label className="block text-sm font-medium">
              Administrator password (required)
              <input ref={password} className={field} type="password" required disabled={busy} autoComplete="off" />
            </label>
            {error && <p role="alert" className="theme-text-error text-sm">{error}</p>}
            {busy && <p role="status" className="theme-text-secondary text-sm">Verifying and submitting account action…</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className={button} onClick={() => close()}>{unresolved ? "Close" : "Cancel"}</button>
              <button type="submit" className={button} disabled={busy || !available || !fresh || !eligible}>
                {unresolved ? "Reconcile original request" : `Confirm ${dialog.action === "suspend" ? "suspension" : "reactivation"}`}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}
