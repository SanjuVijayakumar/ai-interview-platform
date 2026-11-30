import { useCallback, useState } from "react";
import { Link, useLocation, useOutletContext, useParams } from "react-router-dom";
import { AdminAccountStatusBadge, AdminDate, AdminStatsCard } from "../components/admin/AdminUserFields.jsx";
import { AdminInterviewRequestStatus, InterviewStatusBadge } from "../components/admin/AdminInterviewFields.jsx";
import { adminButton, adminCard, formatAdminNumber, formatDuration } from "../components/admin/adminInterviewPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import { FAILURE_LABELS, getAdminEvaluationDetails, RATING_LABELS, RUBRIC_LABELS } from "../services/adminEvaluationsService.js";
import { isAdminInterviewId } from "../services/adminInterviewsService.js";
import { ADMIN_EVALUATIONS_PATH, restoreEvaluationQuery } from "./adminEvaluationNavigation.js";
import { ADMIN_INTERVIEWS_PATH } from "./adminInterviewNavigation.js";
import { ADMIN_USERS_PATH } from "./adminUserNavigation.js";

function AssociationCard({ title, fields, link, label, fallback }) {
  if (!fields) return <AdminStatsCard title={title} fields={[[title === "Interview information" ? "Interview" : "Owner", fallback]]} />;
  return <div className="space-y-3">
    <AdminStatsCard title={title} fields={fields} />
    <Link className={adminButton} to={link}>{label}</Link>
  </div>;
}

function EvaluationFields({ row }) {
  const { interview, owner, rubricWeights } = row;
  return <div className="grid gap-4 lg:grid-cols-2">
    <AssociationCard title="Interview information" fallback="Interview unavailable" label="View Interview Details"
      link={interview && ADMIN_INTERVIEWS_PATH + "/" + interview.id} fields={interview && [
        ["Title", interview.title ?? "Title unavailable"], ["Category", interview.category ?? "Unavailable"],
        ["Difficulty", interview.difficulty ?? "Unavailable"],
      ]} />
    <AssociationCard title="Owner information" fallback="Owner unavailable" label="View Owner Details"
      link={owner && ADMIN_USERS_PATH + "/" + owner.id} fields={owner && [
        ["Name", owner.name ?? "Name unavailable"], ["Email", owner.email ?? "Email unavailable"],
        ["Account status", <AdminAccountStatusBadge status={owner.accountStatus} />],
      ]} />
    <AdminStatsCard title="Attempt information" fields={[
      ["Session status", <InterviewStatusBadge status={row.status} />],
      ["Started", <AdminDate value={row.startedAt} includeTime />], ["Completed", <AdminDate value={row.completedAt} includeTime />],
      ["Duration", formatDuration(row.durationSeconds)], ["Total questions", formatAdminNumber(row.totalQuestions)],
      ["Answered", formatAdminNumber(row.answeredCount)], ["Unanswered", formatAdminNumber(row.unansweredCount)],
    ]} />
    <AdminStatsCard title="Evaluation information" fields={[
      ["Evaluation status", <InterviewStatusBadge status={row.evaluationStatus} />],
      ["Overall score", row.overallScore === null ? "Unavailable" : formatAdminNumber(row.overallScore) + " / 100"],
      ["Performance rating", RATING_LABELS[row.performanceRating] ?? "Unavailable"],
      ["Evaluation attempts", formatAdminNumber(row.evaluationAttemptCount)],
      ["Requested", <AdminDate value={row.evaluationRequestedAt} includeTime />],
      ["Started", <AdminDate value={row.evaluationStartedAt} includeTime />],
      ["Completed", <AdminDate value={row.evaluationCompletedAt} includeTime />],
      ["Failed", <AdminDate value={row.evaluationFailedAt} includeTime />],
      ["Failure category", FAILURE_LABELS[row.evaluationErrorCode] ?? "Unavailable"],
    ]} />
    <AdminStatsCard title="Evaluation configuration" fields={[
      ["Model", row.evaluationModel ?? "Unavailable"], ["Rubric version", row.rubricVersion ?? "Unavailable"],
      ["Prompt version", row.evaluationPromptVersion ?? "Unavailable"],
      ...(rubricWeights ? Object.entries(rubricWeights).map(([key, weight]) =>
        [RUBRIC_LABELS[key] + " weight", formatAdminNumber(weight * 100) + "%"]) : [["Rubric weights", "Unavailable"]]),
    ]} />
  </div>;
}

function EvaluationMessage({ title, children }) {
  return <section className={adminCard + " space-y-2 p-5"}>
    <h2 className="text-xl font-bold">{title}</h2>
    <p role="alert" className="theme-text-secondary text-sm">{children}</p>
  </section>;
}

function EvaluationDetails({ resultId, capability }) {
  const [missing, setMissing] = useState(false);
  const onMissing = useCallback(() => setMissing(true), []);
  const read = useCallback((signal) => getAdminEvaluationDetails(resultId, { capability, signal }), [resultId, capability]);
  const request = useAdminRead(read, capability, { enabled: !missing, onMissing });
  if (!capability.isCurrent()) return null;
  if (missing) return <EvaluationMessage title="Evaluation Not Found">This evaluation is no longer available.</EvaluationMessage>;
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-bold">Evaluation Overview</h2>
      <button type="button" className={adminButton} disabled={request.loading} onClick={request.load}>Refresh evaluation</button>
    </div>
    <AdminInterviewRequestStatus label="evaluation details" {...request} />
    {request.data && <EvaluationFields row={request.data.evaluation} />}
  </>;
}

export default function AdminEvaluationDetailsPage() {
  const { resultId } = useParams();
  const { state, key } = useLocation();
  const { capability, evaluationReturn } = useOutletContext();
  const returnKey = state?.evaluationReturnKey;
  const listingState = restoreEvaluationQuery(evaluationReturn, returnKey, capability) ? { evaluationReturnKey: returnKey } : null;
  return <div className="min-w-0 space-y-6 theme-text-primary">
    <Link className={adminButton} to={ADMIN_EVALUATIONS_PATH} state={listingState}>Back to Evaluations</Link>
    {isAdminInterviewId(resultId)
      ? <EvaluationDetails key={key + ":" + resultId} resultId={resultId} capability={capability} />
      : <EvaluationMessage title="Invalid Evaluation ID">Choose a result from Evaluation Management.</EvaluationMessage>}
  </div>;
}
