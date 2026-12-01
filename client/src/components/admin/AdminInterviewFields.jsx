import { maxAdminPage, PAGE_SIZES } from "../../pages/adminUserNavigation.js";
import { adminButton, adminInput, formatAdminNumber, STATUS_LABELS } from "./adminInterviewPresentation.js";

export function InterviewStatusBadge({ status }) {
  const color = status === "completed" ? "theme-success-surface theme-text-success"
    : status === "failed" ? "theme-error-surface theme-text-error"
      : ["in-progress", "pending"].includes(status) ? "theme-accent-soft-surface theme-text-accent"
        : "theme-raised-surface theme-text-secondary";
  return <span className={`inline-block whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold ${color}`}>
    {STATUS_LABELS[status]}
  </span>;
}

export function AdminInterviewRequestStatus({ label, data, loading, error, load }) {
  if (loading) return <p role="status" className="theme-text-secondary text-sm">
    {data ? "Refreshing" : "Loading"} {label}…
  </p>;
  if (!error) return null;
  return <div className="theme-error-surface theme-border-error flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
    <p role="alert" className="theme-text-error text-sm">
      {data ? `Could not refresh ${label}. Showing previously loaded results.` : `Could not load ${label}.`}
    </p>
    <button type="button" className={adminButton} onClick={load}>Retry {label}</button>
  </div>;
}

export function AdminInterviewPagination({ label, pageSizeLabel, query, data, onChange, exactEmptyTotal = false }) {
  const { page, limit } = query;
  const totalPages = data?.pagination.totalPages;
  const maxPage = maxAdminPage(limit);
  return <footer className="theme-border flex flex-wrap items-center justify-between gap-4 border-t p-4">
    <label className="flex items-center gap-2 text-sm theme-text-secondary">
      {pageSizeLabel}
      <select className={adminInput} value={limit} onChange={(event) => onChange({ page: 1, limit: Number(event.target.value) })}>
        {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
      </select>
    </label>
    <nav aria-label={label} className="flex flex-wrap items-center gap-2">
      <button type="button" className={adminButton} disabled={!data || page <= 1}
        onClick={() => onChange({ page: page - 1, limit })}>Previous</button>
      <p aria-live="polite" className="px-2 text-sm theme-text-secondary">
        {data && exactEmptyTotal && totalPages === 0 ? `Page ${page} · 0 total pages · 0 matching records` :
          data ? `Page ${page} of ${Math.max(1, totalPages)} · ${formatAdminNumber(data.pagination.totalRecords)} matching records` : `Page ${page}`}
      </p>
      <button type="button" className={adminButton} disabled={!data || page >= totalPages || page >= maxPage}
        onClick={() => onChange({ page: page + 1, limit })}>Next</button>
      {data && page > Math.max(1, totalPages) &&
        <button type="button" className={adminButton} onClick={() => onChange({ page: 1, limit })}>First page</button>}
    </nav>
    {totalPages > maxPage && <p className="basis-full text-sm theme-text-secondary">Narrow the filters to reach later results.</p>}
  </footer>;
}
