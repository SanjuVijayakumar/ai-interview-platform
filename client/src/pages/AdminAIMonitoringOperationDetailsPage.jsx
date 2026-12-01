import { useCallback } from "react";
import { Link, useLocation, useOutletContext, useParams } from "react-router-dom";
import { MonitoringCount, MonitoringHeader, MonitoringOutcome, MonitoringStatus } from "../components/admin/AdminMonitoringFields.jsx";
import { AdminDate, AdminDetailField } from "../components/admin/AdminUserFields.jsx";
import { adminButton, adminCard, formatAdminNumber as number } from "../components/admin/adminInterviewPresentation.js";
import { OPERATIONS_PATH, OPERATION_TYPES, PROVIDERS, durationLabel, stateLabel } from "../components/admin/adminMonitoringPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import { getAdminAIMonitoringOperationDetails } from "../services/adminAIMonitoringService.js";
import { restoreHistoryFilters, validOperationId } from "./adminMonitoringNavigation.js";

function Fields({ fields }) {
  return <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
    {fields.map(([label, value]) => <AdminDetailField key={label} label={label}>{value}</AdminDetailField>)}
  </dl>;
}

function Overview({ row }) {
  const pending = row.invocationCapture === "pending";
  const unresolved = pending ? "Unknown (pending)" : "Unavailable";
  const count = (value) => <MonitoringCount value={value} capture={row.invocationCapture} />;
  return <section className={adminCard + " space-y-4 p-5"} aria-label="Operation overview">
    <h3 className="text-lg font-semibold">Operation overview</h3>
    {row.outcome === "incomplete" && <p className="text-sm theme-text-secondary">
      This operation was still open at the 30-minute observation threshold. Completion time and duration are unknown.
    </p>}
    <Fields fields={[
      ["Operation UUID", row.id], ["Schema version", number(row.schemaVersion)], ["Operation type", OPERATION_TYPES[row.operationType]],
      ["Trigger", stateLabel(row.trigger)], ["Outcome", <MonitoringOutcome outcome={row.outcome} />],
      ["Provider", PROVIDERS[row.provider] ?? "Unresolved"], ["Configured model", row.configuredModel ?? unresolved],
      ["Started at", <AdminDate value={row.startedAt} includeTime />],
      ["Completed at", row.completedAt ? <AdminDate value={row.completedAt} includeTime /> : unresolved],
      ["Duration", pending ? unresolved : durationLabel(row.durationMs)],
      ["Terminal stage", pending ? unresolved : stateLabel(row.terminalStage)],
      ["Error category", row.outcome === "failed" ? stateLabel(row.errorCategory) : pending ? unresolved : "Not applicable"],
      ["Cancellation reason", row.outcome === "cancelled" ? stateLabel(row.cancellationReason) : pending ? unresolved : "Not applicable"],
      ["Observed HTTP status", row.httpStatus ?? unresolved],
      ["Evaluation persistence outcome", row.operationType === "question_generation" ? "Not applicable" :
        row.persistenceOutcome === null ? unresolved : stateLabel(row.persistenceOutcome)],
      ["Invocation capture", stateLabel(row.invocationCapture)],
      ["Observed invocations", count(row.observedInvocationCount)],
      ["Observed application retries", count(row.observedApplicationRetryCount)],
    ]} />
    <p className="text-sm theme-text-secondary">HTTP status describes an observed response. Workflow outcome and evaluation persistence describe separate events.</p>
  </section>;
}

function Invocations({ row }) {
  return <section aria-label="Provider invocations" className={adminCard + " space-y-4 p-5"}>
    <h3 className="text-lg font-semibold">Provider invocations</h3>
    {row.invocationCapture === "truncated" && <p className="text-sm theme-text-warning">
      Invocation capture is truncated. The entries and counts shown are lower bounds.
    </p>}
    {row.invocations.length === 0 && <p className="text-sm theme-text-secondary">
      {row.invocationCapture === "pending" ? "Invocation capture is pending." : "No provider invocations were captured."}
    </p>}
    {row.invocations.length > 0 && <ol className="grid gap-4 xl:grid-cols-2">
      {row.invocations.map((invocation, index) => <li key={index} className="theme-inset-surface min-w-0 space-y-3 rounded-xl p-4">
        <h4 className="font-semibold">Invocation {number(invocation.invocationOrdinal)}</h4>
        <Fields fields={[
          ["Batch ordinal", invocation.batchOrdinal ?? (row.operationType === "question_generation" ? "Not applicable" : "Unavailable")],
          ["Application retry ordinal", number(invocation.applicationRetryOrdinal)],
          ["Provider", PROVIDERS[invocation.provider]], ["Configured model", invocation.configuredModel ?? "Unavailable"],
          ["Started at", <AdminDate value={invocation.startedAt} includeTime />], ["Duration", durationLabel(invocation.durationMs)],
          ["Outcome", <MonitoringOutcome outcome={invocation.outcome} />],
          ["Error category", invocation.outcome === "failed" ? stateLabel(invocation.errorCategory) : "Not applicable"],
          ["Upstream HTTP status", invocation.upstreamHttpStatus ?? "Unavailable"],
          ["Reported input tokens", number(invocation.inputTokens)], ["Reported output tokens", number(invocation.outputTokens)],
          ["Reported total tokens", number(invocation.totalTokens)], ["Usage availability", stateLabel(invocation.usageAvailability)],
          ["SDK retry observability", invocation.sdkRetryObservability === "unknown" ? "Unknown" : "Single transport configured"],
        ]} />
      </li>)}
    </ol>}
  </section>;
}

export default function AdminAIMonitoringOperationDetailsPage() {
  const { operationId } = useParams();
  const { capability, monitoringReturn } = useOutletContext();
  const { state } = useLocation();
  const key = state?.monitoringReturnKey;
  const returnState = restoreHistoryFilters(monitoringReturn, key, capability) ? { monitoringReturnKey: key } : undefined;
  const valid = validOperationId(operationId);
  const read = useCallback((signal) => getAdminAIMonitoringOperationDetails(operationId, { capability, signal }), [operationId, capability]);
  const request = useAdminRead(read, capability, { enabled: valid, clearOnMissing: true });
  const missing = request.errorStatus === 404;
  const row = missing || request.errorStatus === 503 ? null : request.data?.operation;
  return <section aria-label="AI operation details" className="min-w-0 space-y-6 theme-text-primary">
    <MonitoringHeader title="Operation Details" request={request} enabled={valid}>
      <Link to={OPERATIONS_PATH} state={returnState} className={adminButton}>Back to operation history</Link>
    </MonitoringHeader>
    {!valid && <p role="alert" className={adminCard + " p-5"}>Invalid operation ID.</p>}
    {missing && <p role="status" className={adminCard + " p-5"}>This operation is missing or outside retained history.</p>}
    {valid && !missing && <MonitoringStatus label="operation details" request={request} />}
    {row && <><Overview row={row} /><Invocations row={row} /></>}
  </section>;
}
