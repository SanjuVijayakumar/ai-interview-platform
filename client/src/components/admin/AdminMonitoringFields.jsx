import { AdminDate } from "./AdminUserFields.jsx";
import { adminButton, adminCard, adminInput, formatAdminNumber } from "./adminInterviewPresentation.js";
import { AdminInterviewRequestStatus } from "./AdminInterviewFields.jsx";
import { OPERATION_TYPES, OUTCOMES, PROVIDERS, monitorWindow, stateLabel } from "./adminMonitoringPresentation.js";

export function MonitoringOutcome({ outcome }) {
  const color = {
    succeeded: "theme-success-surface theme-text-success", failed: "theme-error-surface theme-text-error",
    in_progress: "theme-accent-soft-surface theme-text-accent", incomplete: "theme-warning-surface theme-text-warning",
  }[outcome] ?? "theme-raised-surface theme-text-secondary";
  return <span className={"inline-block whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold " + color}>
    {OUTCOMES[outcome] ?? stateLabel(outcome)}
  </span>;
}

export function MonitoringCount({ value, capture }) {
  if (value === null) return "Unknown (pending)";
  return capture === "truncated" ? "At least " + formatAdminNumber(value) : formatAdminNumber(value);
}

export function MonitoringSelect({ label, value, choices, change, all }) {
  return <label className="grid min-w-0 gap-1.5 text-sm font-medium">
    {label}
    <select className={adminInput} value={value} onChange={(event) => change(event.target.value)}>
      {all && <option value="">{all}</option>}
      {Object.entries(choices).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>;
}

export function MonitoringFilters({ filters, change, clear, children }) {
  const invalid = !monitorWindow(filters);
  return <section aria-label="Monitoring filters" className={adminCard + " p-4"}>
    <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <MonitoringSelect label="Date range" value={filters.range}
        choices={{ 1: "Last 24 hours", 7: "Last 7 days", 30: "Last 30 days", custom: "Custom date range" }}
        change={(range) => change({ range })} />
      {filters.range === "custom" && [["from", "From (UTC)"], ["to", "To (UTC, exclusive)"]].map(([key, label]) =>
        <label key={key} className="grid min-w-0 gap-1.5 text-sm font-medium">{label}
          <input type="datetime-local" className={adminInput + " w-full min-w-0"} value={filters[key]}
            aria-invalid={invalid} aria-describedby={invalid ? "monitoring-window-error" : undefined}
            onChange={(event) => change({ [key]: event.target.value })} />
        </label>)}
      <MonitoringSelect label="Operation type" value={filters.operationType} choices={OPERATION_TYPES}
        all="All operation types" change={(operationType) => change({ operationType })} />
      <MonitoringSelect label="Provider" value={filters.provider} choices={PROVIDERS}
        all="All providers" change={(provider) => change({ provider })} />
      {children}
      <div><button className={adminButton} type="button" onClick={clear}>Clear filters</button></div>
    </div>
    {invalid && <p role="alert" id="monitoring-window-error" className="mt-3 text-sm theme-text-error">
      Enter a UTC start and end in order, up to 31 days apart, with an end no later than now.
    </p>}
  </section>;
}

export function MonitoringStatus({ label, request }) {
  if (request.errorStatus !== 503) return <AdminInterviewRequestStatus label={label} {...request} />;
  return <div className={adminCard + " flex flex-wrap items-center justify-between gap-3 p-4"}>
    <p role="alert">Monitoring data is currently unavailable.</p>
    <button type="button" className={adminButton} onClick={request.load}>Retry {label}</button>
  </div>;
}

export function MonitoringHeader({ title, description, request, enabled = true, children }) {
  return <div className="theme-welcome-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5 sm:p-6">
    <div className="min-w-0">
      <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
      {description && <p className="mt-1 text-sm theme-text-secondary">{description}</p>}
      {request.data?.coverage && <p className="mt-3 text-xs theme-text-secondary">
        Last successful observation <AdminDate value={request.data.coverage.generatedAt} includeTime />
      </p>}
    </div>
    <div className="flex flex-wrap gap-2">
      {children}
      <button type="button" className={adminButton} disabled={!enabled || request.loading} onClick={request.load}>Refresh</button>
    </div>
  </div>;
}

export function MonitoringCoverage({ window, coverage, truncated }) {
  return <section className={adminCard + " space-y-2 p-5 text-sm theme-text-secondary"} aria-label="Monitoring coverage">
    <h3 className="text-base font-semibold theme-text-primary">Monitoring coverage</h3>
    <p>Best-effort monitoring · Partial SDK retry observability · {coverage.retentionDays}-day visibility</p>
    {coverage.collectionStartedAt && <p>Collection rollout <AdminDate value={coverage.collectionStartedAt} includeTime /></p>}
    <p>Requested window <AdminDate value={window.requested.from} includeTime /> to <AdminDate value={window.requested.to} includeTime /> (end exclusive)</p>
    <p>Effective window {window.effective ? <><AdminDate value={window.effective.from} includeTime /> to{" "}
      <AdminDate value={window.effective.to} includeTime /></> : "Outside retained history"}</p>
    {truncated > 0 && <p className="theme-text-warning">{formatAdminNumber(truncated)} {truncated === 1 ? "operation" : "operations"} with truncated invocation capture.
      Captured invocation and usage counts are lower bounds.</p>}
  </section>;
}
