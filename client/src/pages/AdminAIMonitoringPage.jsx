import { useCallback, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { MonitoringCoverage, MonitoringFilters, MonitoringHeader, MonitoringStatus } from "../components/admin/AdminMonitoringFields.jsx";
import { AdminDate, AdminStatsCard } from "../components/admin/AdminUserFields.jsx";
import { adminButton, adminCard, formatAdminNumber as number } from "../components/admin/adminInterviewPresentation.js";
import {
  DEFAULT_MONITORING_FILTERS, OPERATIONS_PATH, OPERATION_TYPES, OUTCOME_COLORS, OUTCOMES, PROVIDERS, durationLabel,
  monitorWindow, rateLabel, stateLabel, summaryQuery,
} from "../components/admin/adminMonitoringPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import { getAdminAIMonitoringSummary } from "../services/adminAIMonitoringService.js";

const operationFields = (metrics) => [
  ["Recorded operations", number(metrics.recorded)], ["Succeeded", number(metrics.succeeded)], ["Failed", number(metrics.failed)],
  ["Cancelled", number(metrics.cancelled)], ["In progress", number(metrics.inProgress)], ["Incomplete", number(metrics.incomplete)],
  ["Workflow success rate", rateLabel(metrics.successRate)],
];
const durationFields = (metrics) => [
  ["Average duration", durationLabel(metrics.averageMs)], ["P50 duration", durationLabel(metrics.p50Ms)],
  ["P95 duration", durationLabel(metrics.p95Ms)], ["Duration samples", number(metrics.sampleCount)],
];

function Outcomes({ operations }) {
  return <section className={adminCard + " p-5"} aria-label="Operation outcomes">
    <h3 className="text-lg font-semibold">Operation outcomes</h3>
    <ul className="mt-4 space-y-3">
      {Object.entries(OUTCOMES).map(([key, label]) => {
        const count = operations[key === "in_progress" ? "inProgress" : key];
        return <li key={key} className="grid grid-cols-[6.5rem_minmax(0,1fr)_auto] items-center gap-3 text-sm">
          <span>{label}</span>
          <span aria-hidden="true" className="theme-inset-surface block h-2 overflow-hidden rounded-full">
            <span className="block h-full" style={{ width: (operations.recorded ? count / operations.recorded * 100 : 0) + "%",
              backgroundColor: OUTCOME_COLORS[key] }} />
          </span>
          <span className="tabular-nums">{number(count)}</span>
        </li>;
      })}
    </ul>
  </section>;
}

function Usage({ usage, title }) {
  return <section aria-label={title} className="space-y-2">
    <h4 className="font-semibold">{title}</h4>
    <dl className="grid gap-2 sm:grid-cols-3">
      {Object.entries(usage).map(([kind, value]) => <div key={kind} className="theme-inset-surface min-w-0 rounded-xl p-3">
        <dt className="text-sm theme-text-secondary">Reported {kind} tokens</dt>
        <dd className="mt-1 font-semibold">{value.tokens === null && value.knownInvocations > 0 ? "Outside display range" : number(value.tokens)}</dd>
        <dd className="text-xs theme-text-secondary">{number(value.knownInvocations)} known {value.knownInvocations === 1 ? "invocation" : "invocations"}
          {" · "}{rateLabel(value.coverageRate)} coverage</dd>
      </div>)}
    </dl>
  </section>;
}

function ProviderMetrics({ rows }) {
  return <section className={adminCard + " space-y-4 p-5"}>
    <h3 className="text-lg font-semibold">Provider performance</h3>
    <p className="text-sm theme-text-secondary">Invocation success rate uses succeeded and failed dispatches. OpenAI SDK-internal retries remain unknown.</p>
    {!rows.length && <p className="text-sm theme-text-secondary">No resolved provider breakdown for this filter.</p>}
    <div className="grid gap-4 xl:grid-cols-2">
      {rows.map(({ provider, invocations, usage }) => <article key={provider} className="min-w-0 space-y-4">
        <AdminStatsCard title={PROVIDERS[provider]} fields={[
          ["Observed invocations", number(invocations.observed)], ["Successful invocations", number(invocations.succeeded)],
          ["Failed invocations", number(invocations.failed)], ["Cancelled invocations", number(invocations.cancelled)],
          ["Unobserved outcomes", number(invocations.unobserved)], ["Application retries", number(invocations.observedApplicationRetries)],
          ["Invocation success rate", rateLabel(invocations.observedSuccessRate)], ["Truncated operations", number(invocations.truncatedOperationCount)],
          ["Last observed invocation", <AdminDate value={invocations.lastObservedAt} includeTime />],
        ]} />
        <Usage title={PROVIDERS[provider] + " token usage"} usage={usage} />
      </article>)}
    </div>
  </section>;
}

function Errors({ rows, provider = false }) {
  const title = provider ? "Provider errors" : "Workflow errors";
  return <section className={adminCard + " space-y-3 p-5"}>
    <h3 className="text-lg font-semibold">{title}</h3>
    {rows.length === 0 ? <p className="text-sm theme-text-secondary">No {title.toLowerCase()} recorded.</p> :
      <div className="theme-focus-ring overflow-x-auto" role="region" aria-label={title} tabIndex={0}>
        <table className="w-full min-w-64 text-left text-sm">
          <caption className="sr-only">{title}</caption>
          <thead className="theme-inset-surface"><tr>
            {[provider ? "Provider" : "Terminal stage", "Error category", "Count"].map((label) =>
              <th key={label} scope="col" className="p-2">{label}</th>)}
          </tr></thead>
          <tbody className="divide-y theme-dividers">{rows.map((row) => <tr key={(row.provider ?? row.stage) + row.category}>
            <td className="p-2">{provider ? PROVIDERS[row.provider] : stateLabel(row.stage)}</td>
            <td className="p-2">{stateLabel(row.category)}</td><td className="p-2">{number(row.count)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
  </section>;
}

export default function AdminAIMonitoringPage() {
  const { capability, listingScope } = useOutletContext();
  const [filters, setFilters] = useState(DEFAULT_MONITORING_FILTERS);
  const ready = Boolean(monitorWindow(filters));
  const read = useCallback((signal) => getAdminAIMonitoringSummary({ ...summaryQuery(filters), capability, signal }), [capability, filters]);
  const request = useAdminRead(read, capability, { enabled: ready });
  const data = request.errorStatus === 503 ? null : request.data;
  return <section aria-label="AI Monitoring" className="min-w-0 space-y-6 theme-text-primary">
    <MonitoringHeader title="AI Monitoring" description="Review recorded AI workflows, provider invocations, and reported token usage."
      request={request} enabled={ready}>
      <Link to={OPERATIONS_PATH} state={ready ? { monitoringScope: listingScope, monitoringFilters: filters } : undefined}
        className={adminButton}>Operation history</Link>
    </MonitoringHeader>
    <MonitoringFilters filters={filters} change={(patch) => setFilters((current) => ({ ...current, ...patch }))}
      clear={() => setFilters(DEFAULT_MONITORING_FILTERS)} />
    {ready && <MonitoringStatus label="monitoring summary" request={request} />}
    {data && <>
      <MonitoringCoverage window={data.window} coverage={data.coverage} truncated={data.invocations.truncatedOperationCount} />
      {data.operations.recorded === 0 && <p role="status" className={adminCard + " p-5"}>No monitoring operations match this window and filters.</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <AdminStatsCard title="Workflow operations" fields={operationFields(data.operations)} />
        <Outcomes operations={data.operations} />
      </div>
      <p className="text-sm theme-text-secondary">Workflow success rate excludes cancelled, incomplete, and in-progress operations.</p>
      <AdminStatsCard title="AI operation duration" fields={durationFields(data.duration)} />
      <p className="text-sm theme-text-secondary">P50 and P95 use nearest rank. Samples include valid durations from cancelled operations.</p>
      <ProviderMetrics rows={data.byProvider} />
      <div className={adminCard + " space-y-3 p-5"}>
        <Usage usage={data.usage} title="Token usage" />
        <p className="text-sm theme-text-secondary">Usage coverage is based on captured invocations. Coverage can differ by provider and token field.</p>
      </div>
      <section aria-label="Operation type breakdown" className="space-y-3">
        <h3 className="text-lg font-semibold">Operation type breakdown</h3>
        <div className="grid gap-4 lg:grid-cols-2">
          {data.byOperationType.map(({ operationType, operations, duration }) => <AdminStatsCard key={operationType}
            title={OPERATION_TYPES[operationType]} fields={[...operationFields(operations), ...durationFields(duration)]} />)}
        </div>
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Errors rows={data.operationErrors} />
        <Errors rows={data.providerErrors} provider />
      </div>
    </>}
  </section>;
}
