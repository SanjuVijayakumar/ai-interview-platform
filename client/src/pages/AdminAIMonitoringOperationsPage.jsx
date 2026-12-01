import { useCallback, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { AdminInterviewPagination } from "../components/admin/AdminInterviewFields.jsx";
import {
  MonitoringCount, MonitoringCoverage, MonitoringFilters, MonitoringHeader, MonitoringOutcome, MonitoringSelect, MonitoringStatus,
} from "../components/admin/AdminMonitoringFields.jsx";
import { AdminDate } from "../components/admin/AdminUserFields.jsx";
import { adminButton, adminCard } from "../components/admin/adminInterviewPresentation.js";
import {
  ERROR_CATEGORIES, MONITORING_PATH, OPERATIONS_PATH, OPERATION_TYPES, OUTCOMES, PROVIDERS, STAGES, durationLabel, monitorWindow, stateLabel,
} from "../components/admin/adminMonitoringPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import { getAdminAIMonitoringOperations } from "../services/adminAIMonitoringService.js";
import { DEFAULT_HISTORY_FILTERS, historyQuery, restoreDashboardFilters, restoreHistoryFilters } from "./adminMonitoringNavigation.js";

const columns = ["Operation", "Provider", "Model", "Trigger", "Outcome", "Started at", "Duration",
  "Observed invocations", "Application retries", "Error category", "Actions"];
const cell = "px-2.5 py-3";
const labels = (choices) => Object.fromEntries(choices.map((choice) => [choice, stateLabel(choice)]));

function OperationTable({ rows, returnKey, save }) {
  return <div role="region" aria-label="Operation history table" tabIndex={0} className="theme-focus-ring overflow-x-auto">
    <table className="w-full min-w-[68rem] text-left text-sm">
      <caption className="sr-only">Recorded AI operations</caption>
      <thead className="theme-inset-surface theme-text-secondary"><tr>
        {columns.map((column) => <th key={column} scope="col" className="px-2.5 py-2">{column}</th>)}
      </tr></thead>
      <tbody className="divide-y theme-dividers">{rows.map((row) => <tr key={row.id} className="theme-hover-surface">
        <th scope="row" className={cell}>{OPERATION_TYPES[row.operationType]}</th>
        <td className={cell}>{PROVIDERS[row.provider] ?? "Unresolved"}</td>
        <td className={cell}>{row.configuredModel ?? "Unavailable"}</td>
        <td className={cell}>{stateLabel(row.trigger)}</td>
        <td className={cell}><MonitoringOutcome outcome={row.outcome} /></td>
        <td className={cell}><AdminDate value={row.startedAt} includeTime /></td>
        <td className={cell}>{durationLabel(row.durationMs)}</td>
        <td className={cell}><MonitoringCount value={row.observedInvocationCount} capture={row.invocationCapture} /></td>
        <td className={cell}><MonitoringCount value={row.observedApplicationRetryCount} capture={row.invocationCapture} /></td>
        <td className={cell}>{stateLabel(row.errorCategory)}</td>
        <td className={cell}><Link to={OPERATIONS_PATH + "/" + row.id} className={adminButton}
          state={{ monitoringReturnKey: returnKey }} onClick={save}>View Details</Link></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function Listing({ initial, capability, returnKey, saveReturn }) {
  const [settings, setSettings] = useState(initial);
  const ready = Boolean(monitorWindow(settings));
  const change = (patch) => setSettings((current) => ({ ...current, page: 1, ...patch }));
  const read = useCallback((signal) => getAdminAIMonitoringOperations({ ...historyQuery(settings), capability, signal }), [settings, capability]);
  const request = useAdminRead(read, capability, { enabled: ready });
  const data = request.errorStatus === 503 ? null : request.data;
  return <section aria-label="AI operation history" className="min-w-0 space-y-6 theme-text-primary">
    <MonitoringHeader title="Operation History" description="Browse recorded AI operations, newest first." enabled={ready} request={request}>
      <Link to={MONITORING_PATH} className={adminButton}>Monitoring dashboard</Link>
    </MonitoringHeader>
    <MonitoringFilters filters={settings} change={change} clear={() => setSettings(DEFAULT_HISTORY_FILTERS)}>
      <MonitoringSelect label="Outcome" all="All outcomes" value={settings.outcome} choices={OUTCOMES} change={(outcome) => change({ outcome })} />
      <MonitoringSelect label="Terminal stage" all="All stages" value={settings.terminalStage} choices={labels(STAGES)}
        change={(terminalStage) => change({ terminalStage })} />
      <MonitoringSelect label="Error category" all="All categories" value={settings.errorCategory} choices={labels(ERROR_CATEGORIES)}
        change={(errorCategory) => change({ errorCategory })} />
    </MonitoringFilters>
    {ready && <MonitoringStatus label="operation history" request={request} />}
    {data && <MonitoringCoverage coverage={data.coverage} window={data.window} />}
    <section aria-label="Recorded operations" aria-busy={ready && request.loading} className={adminCard}>
      {data?.operations.length > 0 && <OperationTable rows={data.operations} returnKey={returnKey}
        save={() => saveReturn({ key: returnKey, capability, settings })} />}
      {data?.operations.length === 0 && <p className="p-5 text-sm theme-text-secondary" role="status">
        {settings.page > Math.max(1, data.pagination.totalPages) ? "No operations on this page." : "No operations match this window and filters."}
      </p>}
      <AdminInterviewPagination label="Operation pagination" pageSizeLabel="Operations per page" query={settings}
        data={data} onChange={change} exactEmptyTotal />
    </section>
  </section>;
}

export default function AdminAIMonitoringOperationsPage() {
  const { capability, listingScope, monitoringReturn, setMonitoringReturn } = useOutletContext();
  const location = useLocation();
  const initial = restoreHistoryFilters(monitoringReturn, location.key, capability) ??
    restoreHistoryFilters(monitoringReturn, location.state?.monitoringReturnKey, capability) ??
    restoreDashboardFilters(location.state, listingScope) ?? DEFAULT_HISTORY_FILTERS;
  return <Listing key={location.key} initial={initial} capability={capability} returnKey={location.key} saveReturn={setMonitoringReturn} />;
}
