import { useCallback, useState } from "react";
import { Link, useLocation, useOutletContext, useParams } from "react-router-dom";
import { AdminAccountStatusBadge, AdminDate, AdminDetailField, AdminStatsCard } from "../components/admin/AdminUserFields.jsx";
import { AdminInterviewPagination, AdminInterviewRequestStatus, InterviewStatusBadge } from "../components/admin/AdminInterviewFields.jsx";
import { adminButton, adminCard, formatAdminNumber, formatDuration, STATUS_LABELS } from "../components/admin/adminInterviewPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import {
  getAdminInterviewAttempts, getAdminInterviewDetails, getAdminInterviewQuestions, isAdminInterviewId,
} from "../services/adminInterviewsService.js";
import { ADMIN_INTERVIEWS_PATH, restoreInterviewQuery } from "./adminInterviewNavigation.js";
import { ADMIN_USERS_PATH } from "./adminUserNavigation.js";
import { ADMIN_EVALUATIONS_PATH } from "./adminEvaluationNavigation.js";

const ratings = { excellent: "Excellent", strong: "Strong", developing: "Developing", "needs-practice": "Needs practice" };
const questionColumns = ["Order", "Question", "Category", "Difficulty", "Creation date"];
const attemptColumns = ["Status", "Started", "Completed", "Duration", "Total questions", "Evaluation status", "Overall score", "Performance rating", "Actions"];

function SectionHeading({ id, title, loading, load }) {
  return <header className="flex flex-wrap items-center justify-between gap-3">
    <h2 id={id} className="text-xl font-bold">{title}</h2>
    <button type="button" className={adminButton} onClick={load} disabled={loading}>Refresh {title.toLowerCase()}</button>
  </header>;
}

function OwnerInformation({ owner }) {
  return <section className={`${adminCard} space-y-3 p-5`} aria-labelledby="interview-owner-heading">
    <h3 id="interview-owner-heading" className="font-semibold">Owner information</h3>
    {owner ? <>
      <dl className="grid gap-3 sm:grid-cols-2">
        <AdminDetailField label="Name">{owner.name ?? "Name unavailable"}</AdminDetailField>
        <AdminDetailField label="Email">{owner.email ?? "Email unavailable"}</AdminDetailField>
        <AdminDetailField label="Account status"><AdminAccountStatusBadge status={owner.accountStatus} /></AdminDetailField>
      </dl>
      {isAdminInterviewId(owner.id) && <Link to={`${ADMIN_USERS_PATH}/${owner.id}`}
        className={`${adminButton} theme-text-accent`}>View Owner Details</Link>}
    </> : <p className="theme-text-secondary text-sm">Owner unavailable</p>}
  </section>;
}

function Overview({ interviewId, capability, onMissing }) {
  const read = useCallback((signal) => getAdminInterviewDetails(interviewId, { capability, signal }), [interviewId, capability]);
  const request = useAdminRead(read, capability, { onMissing });
  const { interview, attempts, evaluations } = request.data ?? {};
  return <section aria-labelledby="interview-overview-heading" className="space-y-4">
    <SectionHeading id="interview-overview-heading" title="Interview Overview" {...request} />
    <AdminInterviewRequestStatus label="interview overview" {...request} />
    {interview && <>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className={`${adminCard} p-5`} aria-labelledby="interview-title">
          <h3 id="interview-title" className="wrap-anywhere text-xl font-bold">{interview.title ?? "Title unavailable"}</h3>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2">
            <AdminDetailField label="Category">{interview.category ?? "Unavailable"}</AdminDetailField>
            <AdminDetailField label="Difficulty">{interview.difficulty ?? "Unavailable"}</AdminDetailField>
            <AdminDetailField label="Practice status"><InterviewStatusBadge status={interview.practiceStatus} /></AdminDetailField>
            <AdminDetailField label="Creation date"><AdminDate value={interview.createdAt} /></AdminDetailField>
            <AdminDetailField label="Question count">{formatAdminNumber(interview.questionCount)}</AdminDetailField>
          </dl>
        </section>
        <OwnerInformation owner={interview.owner} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <AdminStatsCard title="Attempt Statistics" fields={[
          ["Total attempts", formatAdminNumber(attempts.total)],
          ["Completed attempts", formatAdminNumber(attempts.completed)],
          ["In-progress attempts", formatAdminNumber(attempts.inProgress)],
          ["Unknown attempt status", formatAdminNumber(attempts.unknownStatus)],
        ]} />
        <AdminStatsCard title="Evaluation Performance" fields={[
          ["Average eligible score", evaluations.averageScore === null ? "Unavailable" : `${formatAdminNumber(evaluations.averageScore)} / 100`],
          ["Scored attempts", formatAdminNumber(evaluations.scoredAttempts)],
          ...["not-requested", "pending", "completed", "failed", "unknown"].map((status) =>
            [STATUS_LABELS[status], formatAdminNumber(evaluations.status[status])]),
        ]} />
      </div>
    </>}
  </section>;
}

function QuestionCells({ row }) {
  return <>
    <td className="px-4 py-3 tabular-nums">{formatAdminNumber(row.order)}</td>
    <th scope="row" className="max-w-lg wrap-anywhere px-4 py-3 font-medium">{row.questionText ?? "Question text unavailable"}</th>
    <td className="max-w-44 wrap-anywhere px-4 py-3">{row.category ?? "Unavailable"}</td>
    <td className="px-4 py-3">{row.difficulty ?? "Unavailable"}</td>
    <td className="px-4 py-3"><AdminDate value={row.createdAt} /></td>
  </>;
}

function AttemptCells({ row }) {
  return <>
    <td className="px-4 py-3"><InterviewStatusBadge status={row.status} /></td>
    <td className="px-4 py-3"><AdminDate value={row.startedAt} /></td>
    <td className="px-4 py-3"><AdminDate value={row.completedAt} /></td>
    <td className="px-4 py-3 tabular-nums">{formatDuration(row.durationSeconds)}</td>
    <td className="px-4 py-3 tabular-nums">{formatAdminNumber(row.totalQuestions)}</td>
    <td className="px-4 py-3"><InterviewStatusBadge status={row.evaluationStatus} /></td>
    <td className="px-4 py-3 tabular-nums">{row.overallScore === null ? "Unavailable" : `${formatAdminNumber(row.overallScore)} / 100`}</td>
    <td className="px-4 py-3">{ratings[row.performanceRating] ?? "Unavailable"}</td>
    <td className="px-4 py-3">{row.status === "completed" && isAdminInterviewId(row.id) &&
      <Link className={adminButton} to={ADMIN_EVALUATIONS_PATH + "/" + row.id}>View Evaluation Details</Link>}</td>
  </>;
}

const questionsSection = {
  key: "questions", title: "Questions", readPage: getAdminInterviewQuestions, columns: questionColumns, Cells: QuestionCells,
};
const attemptsSection = {
  key: "attempts", title: "Attempt History", readPage: getAdminInterviewAttempts, columns: attemptColumns, Cells: AttemptCells,
};

function ChildPage({ definition, interviewId, capability, onMissing }) {
  const { key, title, readPage, columns, Cells } = definition;
  const [query, setQuery] = useState({ page: 1, limit: 25 });
  const read = useCallback((signal) => readPage(interviewId, { capability, signal, ...query }),
    [readPage, interviewId, capability, query]);
  const request = useAdminRead(read, capability, { onMissing });
  const { data, loading } = request;
  const rows = data?.[key];
  const label = title.toLowerCase();
  const outOfRange = data && query.page > Math.max(1, data.pagination.totalPages);
  return <section aria-labelledby={`interview-${key}-heading`} className={`${adminCard} space-y-4`}>
    <div className="space-y-4 p-5 pb-0">
      <SectionHeading id={`interview-${key}-heading`} title={title} {...request} />
      <AdminInterviewRequestStatus label={label} {...request} />
    </div>
    {rows?.length > 0 && <div role="region" aria-label={`${title} table`} tabIndex={0}
      className="theme-focus-ring overflow-x-auto" aria-busy={loading}>
      <table className="w-full min-w-[42rem] text-left text-sm">
        <caption className="sr-only">{title}</caption>
        <thead className="theme-inset-surface theme-text-secondary">
          <tr>{columns.map((column) => <th key={column} scope="col" className="px-4 py-3">{column}</th>)}</tr>
        </thead>
        <tbody className="divide-y theme-dividers">{rows.map((row, index) =>
          <tr key={row.id ?? `legacy-${index}`} className="theme-hover-surface"><Cells row={row} /></tr>)}</tbody>
      </table>
    </div>}
    {rows?.length === 0 && <p className="theme-text-secondary px-5 py-2 text-sm">
      {outOfRange ? `No ${key} on this page.` : `No ${key} are available for this interview.`}
    </p>}
    <AdminInterviewPagination label={`${title} pagination`} pageSizeLabel={`${key === "questions" ? "Questions" : "Attempts"} per page`}
      query={query} data={data} onChange={setQuery} />
  </section>;
}

function InterviewMessage({ title, children }) {
  return <section className={`${adminCard} space-y-2 p-5`}>
    <h2 className="text-xl font-bold">{title}</h2>
    <p role="alert" className="theme-text-secondary text-sm">{children}</p>
  </section>;
}

function InterviewDetails({ interviewId, capability }) {
  const [missing, setMissing] = useState(false);
  const onMissing = useCallback(() => setMissing(true), []);
  if (!capability.isCurrent()) return null;
  if (missing) return <InterviewMessage title="Interview Not Found">This interview is no longer available.</InterviewMessage>;
  return <>
    <Overview interviewId={interviewId} capability={capability} onMissing={onMissing} />
    <ChildPage definition={questionsSection} interviewId={interviewId} capability={capability} onMissing={onMissing} />
    <ChildPage definition={attemptsSection} interviewId={interviewId} capability={capability} onMissing={onMissing} />
  </>;
}

export default function AdminInterviewDetailsPage() {
  const { interviewId } = useParams();
  const { state, key } = useLocation();
  const { capability, interviewReturn } = useOutletContext();
  const returnKey = state?.interviewReturnKey;
  const listingState = restoreInterviewQuery(interviewReturn, returnKey, capability) ? { interviewReturnKey: returnKey } : null;
  return <div className="min-w-0 space-y-6 theme-text-primary">
    <Link className={`${adminButton} gap-2`} to={ADMIN_INTERVIEWS_PATH} state={listingState}>
      <span aria-hidden="true">←</span> Back to Interviews
    </Link>
    {isAdminInterviewId(interviewId)
      ? <InterviewDetails key={`${key}:${interviewId}`} interviewId={interviewId.toLowerCase()} capability={capability} />
      : <InterviewMessage title="Invalid Interview ID">Choose an interview from Interview Management.</InterviewMessage>}
  </div>;
}
