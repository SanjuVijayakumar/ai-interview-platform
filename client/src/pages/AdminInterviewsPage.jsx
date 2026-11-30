import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { AdminAccountStatusBadge, AdminDate } from "../components/admin/AdminUserFields.jsx";
import {
  AdminInterviewPagination, AdminInterviewRequestStatus, InterviewStatusBadge,
} from "../components/admin/AdminInterviewFields.jsx";
import { adminButton, adminCard, adminInput, formatAdminNumber, STATUS_LABELS } from "../components/admin/adminInterviewPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import {
  getAdminInterviews, INTERVIEW_DIFFICULTIES, INTERVIEW_PRACTICE_STATUSES,
} from "../services/adminInterviewsService.js";
import { ADMIN_INTERVIEWS_PATH, DEFAULT_INTERVIEW_QUERY, restoreInterviewQuery } from "./adminInterviewNavigation.js";

const columns = [
  ["title", "Interview title"], [null, "Owner"], [null, "Category"], ["difficulty", "Difficulty"],
  [null, "Practice status"], [null, "Questions"], [null, "Attempts"], ["createdAt", "Creation date"], [null, "Actions"],
];
const filterText = (value) => Array.from(value.replace(/[\p{Cc}\p{Cs}]/gu, "")).slice(0, 100).join("");

function InterviewsTable({ rows, query, onSort, onOpen, returnKey }) {
  return <div role="region" aria-label="Interview listing" tabIndex={0} className="theme-focus-ring overflow-x-auto">
    <table className="w-full min-w-[70rem] text-left text-sm">
      <caption className="sr-only">Administrator interviews</caption>
      <thead className="theme-inset-surface theme-text-secondary"><tr>
        {columns.map(([field, label]) => {
          const sorted = field && query.sortBy === field;
          return <th key={label} scope="col" className="px-3 py-2"
            aria-sort={sorted ? (query.sortOrder === "asc" ? "ascending" : "descending") : undefined}>
            {field
              ? <button type="button" onClick={() => onSort(field)}
                className="theme-focus-ring inline-flex min-h-11 items-center gap-1 rounded-md text-left font-semibold">
                {label}<span aria-hidden="true">{sorted ? (query.sortOrder === "asc" ? "↑" : "↓") : "↕"}</span>
              </button>
              : label}
          </th>;
        })}
      </tr></thead>
      <tbody className="divide-y theme-dividers">
        {rows.map((row) => <tr key={row.id} className="theme-hover-surface">
          <th scope="row" className="max-w-64 wrap-anywhere px-3 py-3 font-semibold">{row.title ?? "Title unavailable"}</th>
          <td className="max-w-56 wrap-anywhere px-3 py-3">
            {row.owner ? <>
              <div>{row.owner.name ?? "Name unavailable"}</div>
              <div className="theme-text-secondary mb-1 text-xs">{row.owner.email ?? "Email unavailable"}</div>
              <AdminAccountStatusBadge status={row.owner.accountStatus} />
            </> : "Owner unavailable"}
          </td>
          <td className="max-w-36 wrap-anywhere px-3 py-3">{row.category ?? "Unavailable"}</td>
          <td className="px-3 py-3">{row.difficulty ?? "Unavailable"}</td>
          <td className="px-3 py-3"><InterviewStatusBadge status={row.practiceStatus} /></td>
          <td className="px-3 py-3 tabular-nums">{formatAdminNumber(row.questionCount)}</td>
          <td className="px-3 py-3 tabular-nums">{formatAdminNumber(row.attemptCount)}</td>
          <td className="px-3 py-3"><AdminDate value={row.createdAt} /></td>
          <td className="px-3 py-3">
            <Link className="theme-text-accent theme-focus-ring inline-flex min-h-11 items-center rounded-md font-semibold underline"
              to={`${ADMIN_INTERVIEWS_PATH}/${row.id}`} state={{ interviewReturnKey: returnKey }} onClick={onOpen}
              aria-label={row.title ? `View Details for ${row.title}` : "View Details for untitled interview"}>
              View Details
            </Link>
          </td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function FilterSelect({ label, value, onChange, options, labels }) {
  return <label className="flex flex-col gap-1.5 text-sm font-medium">
    {label}
    <select className={adminInput} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">All</option>
      {options.map((option) => <option key={option} value={option}>{labels?.[option] ?? option}</option>)}
    </select>
  </label>;
}

function AdminInterviews({ capability, initialQuery, returnKey, saveReturn }) {
  const [query, setQuery] = useState(initialQuery);
  const [draft, setDraft] = useState({ search: initialQuery.search, category: initialQuery.category });
  const search = draft.search.trim();
  const category = draft.category.trim();
  const debouncing = search !== query.search || category !== query.category;
  useEffect(() => {
    if (!debouncing) return;
    const timer = setTimeout(() => setQuery((previous) => ({ ...previous, search, category, page: 1 })), 400);
    return () => clearTimeout(timer);
  }, [debouncing, search, category]);

  const read = useCallback((signal) => getAdminInterviews({
    ...query, category: query.category || undefined, difficulty: query.difficulty || undefined,
    practiceStatus: query.practiceStatus || undefined, capability, signal,
  }), [query, capability]);
  const request = useAdminRead(read, capability, { enabled: !debouncing });
  const { data, loading, load } = request;
  const changeFilter = (change) => setQuery((previous) => ({ ...previous, ...change, page: 1 }));
  const empty = data && data.interviews.length === 0;
  const outOfRange = data && query.page > Math.max(1, data.pagination.totalPages);
  const filtering = query.search || query.category || query.difficulty || query.practiceStatus;

  return <section aria-labelledby="admin-interviews-heading" className="min-w-0 space-y-6 theme-text-primary">
    <div className="theme-welcome-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5 sm:p-6">
      <div>
        <h2 id="admin-interviews-heading" className="text-2xl font-bold tracking-tight sm:text-3xl">Interview Management</h2>
        {data && <p className="mt-2 text-sm theme-text-secondary">{formatAdminNumber(data.pagination.totalRecords)} matching interviews</p>}
      </div>
      <button className={adminButton} type="button" onClick={load} disabled={loading}>Refresh interviews</button>
    </div>
    <AdminInterviewRequestStatus label="interviews" {...request} />
    <section aria-label="Interviews" aria-busy={loading} className={adminCard}>
      <div className="flex flex-wrap items-end gap-3 p-4">
        <label className="flex min-w-0 flex-[1_1_14rem] flex-col gap-1.5 text-sm font-medium">
          Search interview titles
          <input className={adminInput} type="search" value={draft.search}
            onChange={(event) => setDraft({ ...draft, search: filterText(event.target.value) })} />
        </label>
        <label className="flex min-w-0 flex-[1_1_12rem] flex-col gap-1.5 text-sm font-medium">
          Category (exact match)
          <input className={adminInput} value={draft.category}
            onChange={(event) => setDraft({ ...draft, category: filterText(event.target.value) })} />
        </label>
        <FilterSelect label="Difficulty" value={query.difficulty} options={INTERVIEW_DIFFICULTIES}
          onChange={(difficulty) => changeFilter({ difficulty })} />
        <FilterSelect label="Practice status" value={query.practiceStatus} options={INTERVIEW_PRACTICE_STATUSES}
          labels={STATUS_LABELS} onChange={(practiceStatus) => changeFilter({ practiceStatus })} />
        <button className={adminButton} type="button" disabled={!filtering && !draft.search && !draft.category}
          onClick={() => { setDraft({ search: "", category: "" }); changeFilter({ search: "", category: "", difficulty: "", practiceStatus: "" }); }}>
          Clear Filters
        </button>
      </div>
      <InterviewsTable rows={data?.interviews ?? []} query={query} returnKey={returnKey}
        onOpen={() => saveReturn({ key: returnKey, capability, query })}
        onSort={(sortBy) => changeFilter({ sortBy, sortOrder: query.sortBy === sortBy && query.sortOrder === "asc" ? "desc" : "asc" })} />
      {empty && <p className="theme-text-secondary p-6 text-center text-sm">
        {outOfRange ? "No interviews on this page." : filtering ? "No interviews match your filters." : "No interviews are available."}
      </p>}
      <AdminInterviewPagination label="Interview pagination" pageSizeLabel="Interviews per page" data={data} query={query}
        onChange={(next) => setQuery((previous) => ({ ...previous, ...next }))} />
    </section>
  </section>;
}

export default function AdminInterviewsPage() {
  const { capability, interviewReturn, setInterviewReturn } = useOutletContext();
  const location = useLocation();
  const initialQuery = restoreInterviewQuery(interviewReturn, location.state?.interviewReturnKey ?? location.key, capability)
    ?? DEFAULT_INTERVIEW_QUERY;
  return <AdminInterviews key={location.key} capability={capability} initialQuery={initialQuery}
    returnKey={location.key} saveReturn={setInterviewReturn} />;
}
