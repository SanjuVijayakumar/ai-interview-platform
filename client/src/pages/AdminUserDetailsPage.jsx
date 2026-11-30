import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useOutletContext, useParams } from "react-router-dom";
import { AdminAccountStatusBadge, AdminDate, AdminUserAvatar, AdminUserRoleBadge } from "../components/admin/AdminUserFields.jsx";
import AdminAccountManagement from "../components/admin/AdminAccountManagement.jsx";
import { useAuth } from "../contexts/AuthContext.jsx";
import { getAdminUserDetails, getAdminUserInterviews } from "../services/adminUserDetailsService.js";
import { ADMIN_USERS_PATH, isAdminUserId, maxAdminPage, PAGE_SIZES, validateUsersReturnState } from "./adminUserNavigation.js";

const button = "theme-secondary-button theme-focus-ring inline-flex min-h-11 items-center rounded-xl border px-4 py-2 text-sm font-semibold disabled:opacity-60";
const card = "theme-card-surface min-w-0 rounded-2xl border";
const badge = "inline-block rounded-full px-3 py-1 text-xs font-semibold";
const numberFormat = new Intl.NumberFormat();
const formatCount = (count) => numberFormat.format(count);
const formatNumber = (value) => value.toLocaleString(undefined, { maximumSignificantDigits: 21 });
const defaultRequestState = { loading: true, data: null, error: false };
const practiceStatuses = {
  scheduled: ["Scheduled", "theme-raised-surface theme-text-secondary"],
  "in-progress": ["In progress", "theme-inset-surface theme-text-primary"],
  completed: ["Completed", "theme-accent-soft-surface theme-text-accent"],
};

function useUserSection(read, capability, onMissing) {
  const [result, setResult] = useState(null);
  const pending = useRef(null);
  const committedLoad = useRef(null);

  const load = useCallback(async ({ replace = false } = {}) => {
    if ((!replace && pending.current) || !capability.isCurrent()) return;
    if (replace) pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const canPublish = () => pending.current === controller && !controller.signal.aborted && capability.isCurrent();

    setResult((previous) => ({
      read, loading: true, error: false, data: !replace && previous?.read === read ? previous.data : null,
    }));
    try {
      const data = await read(controller.signal);
      if (canPublish()) setResult({ read, loading: false, error: false, data });
    } catch (error) {
      if (!canPublish()) return;
      if (error?.status === 404) onMissing();
      else setResult((previous) => ({ ...previous, loading: false, error: true }));
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [read, capability, onMissing]);

  useLayoutEffect(() => {
    committedLoad.current = load;
    return () => {
      committedLoad.current = null;
      const controller = pending.current;
      pending.current = null;
      controller?.abort();
    };
  }, [load]);

  useEffect(() => {
    let active = true;
    // Dispatch after Strict Mode has replayed the effects for the mounted request.
    queueMicrotask(() => { if (active && committedLoad.current === load) void load(); });
    return () => { active = false; };
  }, [load]);

  const current = result?.read === read && capability.isCurrent() ? result : defaultRequestState;
  return { ...current, load };
}

function SectionHeader({ id, title, loading, load }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 id={id} className="text-xl font-bold">{title}</h2>
      <button type="button" className={button} onClick={load} disabled={loading}>
        Refresh {title.toLowerCase()}
      </button>
    </header>
  );
}

function RequestStatus({ label, loading, error, data, load }) {
  if (loading) return <p role="status" className="text-sm theme-text-secondary">
    {data ? "Refreshing" : "Loading"} {label}…
  </p>;
  if (!error) return null;
  return (
    <div className="theme-error-surface theme-border-error flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
      <p role="alert" className="text-sm theme-text-error">
        {data ? `Could not refresh ${label}. Showing previously loaded results.` : `Could not load ${label}.`}
      </p>
      <button type="button" className={button} onClick={load}>Retry {label}</button>
    </div>
  );
}

function Field({ label, children, className = "" }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <dt className="text-sm theme-text-secondary">{label}</dt>
      <dd className="mt-1 wrap-anywhere font-medium">{children}</dd>
    </div>
  );
}

function AccountProfile({ user }) {
  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <section aria-labelledby="account-profile" className={`${card} p-5`}>
        <div className="flex min-w-0 items-center gap-4">
          <AdminUserAvatar name={user.name} large />
          <h3 id="account-profile" className="min-w-0 wrap-anywhere text-xl font-bold">{user.name ?? "Name unavailable"}</h3>
        </div>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Email">{user.email ?? "Email unavailable"}</Field>
          <Field label="Role"><AdminUserRoleBadge role={user.role} /></Field>
          <Field label="Registration date"><AdminDate value={user.createdAt} /></Field>
          <Field label="Account status"><AdminAccountStatusBadge status={user.accountStatus} /></Field>
          <Field label="Last account status change">{user.accountStatus === "unknown" ? "Unavailable"
            : user.accountStatusChangedAt ? <AdminDate value={user.accountStatusChangedAt} /> : "No status change recorded"}</Field>
        </dl>
      </section>
      <section aria-labelledby="professional-profile" className={`${card} p-5`}>
        <h3 id="professional-profile" className="text-lg font-semibold">Professional Profile</h3>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Years of experience">{user.experience === null ? "Not available" : formatNumber(user.experience)}</Field>
          <Field label="Target role">{user.targetRole === "" ? "No target role set" : user.targetRole ?? "Not available"}</Field>
          <Field label="Skills" className="sm:col-span-2">
            {user.skills?.length ? (
              <ul className="flex flex-wrap gap-2">
                {user.skills.map((skill, index) => (
                  <li key={index} className={`${badge} theme-accent-soft-surface theme-text-accent max-w-full wrap-anywhere`}>
                    {skill === "" ? "Empty entry" : skill}
                  </li>
                ))}
              </ul>
            ) : user.skills === null ? "Not available" : "No skills listed"}
          </Field>
        </dl>
      </section>
    </div>
  );
}

function StatsCard({ title, fields, wide = false }) {
  return (
    <section aria-label={title} className={`${card} p-5 ${wide ? "lg:col-span-2" : ""}`}>
      <h3 className="text-lg font-semibold">{title}</h3>
      <dl className={`mt-4 grid grid-cols-2 gap-4 ${wide ? "sm:grid-cols-3 xl:grid-cols-4" : "sm:grid-cols-3"}`}>
        {fields.map(([label, value]) => (
          <div key={label} className="theme-inset-surface min-w-0 rounded-xl p-3">
            <dt className="text-sm theme-text-secondary">{label}</dt>
            <dd className="mt-1 wrap-anywhere text-xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function AccountStatistics({ interviews, attempts, evaluations }) {
  const { status, averageScore, scoredAttempts } = evaluations;
  return (
    <>
      <p className="text-sm theme-text-secondary">
        Account-level attempt and evaluation statistics may include retained attempts from deleted interviews.
      </p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <StatsCard title="Interview Statistics" fields={[
          ["Total interviews", formatCount(interviews.total)],
          ["Completed interviews", formatCount(interviews.completed)],
          ["Pending interviews", formatCount(interviews.pending)],
        ]} />
        <StatsCard title="Practice Attempts" fields={[
          ["Total attempts", formatCount(attempts.total)],
          ["Completed attempts", formatCount(attempts.completed)],
          ["In-progress attempts", formatCount(attempts.inProgress)],
          ["Unknown status attempts", formatCount(attempts.unknownStatus)],
        ]} />
        <StatsCard title="Evaluation Performance" wide fields={[
          ["Average evaluation score", averageScore === null ? "N/A" : `${formatNumber(averageScore)} / 100`],
          ["Scored attempts", formatCount(scoredAttempts)],
          ["Not requested", formatCount(status["not-requested"])],
          ["Pending", formatCount(status.pending)],
          ["Completed", formatCount(status.completed)],
          ["Failed", formatCount(status.failed)],
          ["Unknown", formatCount(status.unknown)],
        ]} />
      </div>
    </>
  );
}

function UserOverview({ userId, capability, onMissing }) {
  const { administrator } = useAuth();
  const read = useCallback((signal) => getAdminUserDetails(userId, { capability, signal }), [userId, capability]);
  const request = useUserSection(read, capability, onMissing);
  const refresh = () => request.load({ replace: true });
  return (
    <section aria-labelledby="account-overview" className="space-y-4">
      <SectionHeader id="account-overview" title="Account Overview" {...request} />
      <RequestStatus label="account overview" {...request} />
      <AdminAccountManagement user={request.data?.user} available={request.data?.accountManagementAvailable}
        fresh={!request.loading && !request.error} actorId={administrator.identity?.userId.toLowerCase()}
        capability={capability} refresh={refresh} />
      {request.data && (
        <>
          <AccountProfile user={request.data.user} />
          <AccountStatistics {...request.data} />
        </>
      )}
    </section>
  );
}

function InterviewTable({ interviews }) {
  return (
    <div role="region" aria-label="Interview history table" tabIndex={0} className="theme-focus-ring overflow-x-auto">
      <table className="w-full min-w-[46rem] table-fixed text-left text-sm">
        <caption className="sr-only">Interview history in newest-first order</caption>
        <thead className="theme-inset-surface theme-text-secondary">
          <tr>
            {["Interview title", "Category", "Difficulty", "Practice status", "Created date", "Attempt count"].map((label) => (
              <th key={label} className="px-4 py-3" scope="col">{label}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y theme-dividers">
          {interviews.map(({ id, title, category, difficulty, practiceStatus, createdAt, attemptCount }, index) => {
            const [statusLabel, statusColor] = practiceStatuses[practiceStatus];
            return (
              <tr key={id ?? `legacy-${index}`}>
                <th scope="row" className="wrap-anywhere px-4 py-3 font-medium">{title ?? "Title unavailable"}</th>
                <td className="wrap-anywhere px-4 py-3">{category ?? "Category unavailable"}</td>
                <td className="px-4 py-3">{difficulty ?? "Difficulty unavailable"}</td>
                <td className="px-4 py-3"><span className={`${badge} ${statusColor}`}>{statusLabel}</span></td>
                <td className="px-4 py-3"><AdminDate value={createdAt} /></td>
                <td className="wrap-anywhere px-4 py-3 tabular-nums">{formatCount(attemptCount)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function InterviewHistory({ userId, capability, onMissing }) {
  const [{ page, limit }, setQuery] = useState({ page: 1, limit: 25 });
  const read = useCallback((signal) => getAdminUserInterviews(userId, { capability, signal, page, limit }),
    [userId, capability, page, limit]);
  const request = useUserSection(read, capability, onMissing);
  const { data } = request;
  const { totalRecords, totalPages } = data?.pagination ?? {};
  const maxPage = maxAdminPage(limit);
  const empty = data?.interviews.length === 0;
  const outOfRange = empty && page > Math.max(1, totalPages);

  return (
    <section aria-labelledby="interview-history" className="space-y-4">
      <SectionHeader id="interview-history" title="Interview History" {...request} />
      <RequestStatus label="interview history" {...request} />
      <div className={card}>
        {data && (empty
          ? <p className="p-5 text-sm theme-text-secondary">
            {outOfRange ? "This page is no longer available." : totalRecords === 0 ? "No interview history." : "No interviews on this page."}
          </p>
          : <InterviewTable interviews={data.interviews} />)}
        <footer className={`flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5 ${data ? "theme-border border-t" : ""}`}>
          <label className="flex items-center gap-2 text-sm theme-text-secondary">
            Interviews per page
            <select className="theme-input min-h-11 rounded-xl border px-3 py-2" value={limit}
              onChange={(event) => setQuery({ page: 1, limit: Number(event.target.value) })}>
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <nav aria-label="Interview history pagination" className="flex flex-wrap items-center gap-2">
            <button type="button" className={button} disabled={page <= 1}
              onClick={() => setQuery({ page: page - 1, limit })}>Previous</button>
            <p aria-live="polite" className="text-sm theme-text-secondary">
              {data ? `Page ${page} of ${totalPages} · ${formatCount(totalRecords)} matching interviews` : `Page ${page}`}
            </p>
            <button type="button" className={button} disabled={!data || page >= totalPages || page >= maxPage}
              onClick={() => setQuery({ page: page + 1, limit })}>Next</button>
            {outOfRange && (
              <button type="button" className={button} onClick={() => setQuery({ page: 1, limit })}>First page</button>
            )}
          </nav>
          {totalPages > maxPage && (
            <p className="basis-full text-sm theme-text-secondary">Pagination is limited to an offset of 10,000 records.</p>
          )}
        </footer>
      </div>
    </section>
  );
}

function TargetMessage({ title, children }) {
  return (
    <section className={`${card} p-5`} aria-label={title}>
      <h2 className="text-xl font-bold">{title}</h2>
      <p className="mt-2 text-sm theme-text-secondary" role="alert">{children}</p>
    </section>
  );
}

function UserDetails({ userId, capability }) {
  const [missing, setMissing] = useState(false);
  const onMissing = useCallback(() => setMissing(true), []);
  if (!capability.isCurrent()) return null;
  if (missing) {
    return <TargetMessage title="User Not Found">This user account is no longer available.</TargetMessage>;
  }
  return (
    <>
      <UserOverview userId={userId} capability={capability} onMissing={onMissing} />
      <InterviewHistory userId={userId} capability={capability} onMissing={onMissing} />
    </>
  );
}

export default function AdminUserDetailsPage() {
  const { capability, listingScope } = useOutletContext();
  const { userId } = useParams();
  const { state, key } = useLocation();
  const validId = isAdminUserId(userId);
  return (
    <div className="min-w-0 space-y-6 theme-text-primary">
      <Link to={ADMIN_USERS_PATH} state={validateUsersReturnState(state, listingScope)}
        className={`${button} gap-2`}>
        <span aria-hidden="true">←</span> Back to Users
      </Link>
      {validId
        ? <UserDetails key={`${key}:${userId.toLowerCase()}`} userId={userId.toLowerCase()} capability={capability} />
        : <TargetMessage title="Invalid User ID">Choose a user from User Management.</TargetMessage>}
    </div>
  );
}
