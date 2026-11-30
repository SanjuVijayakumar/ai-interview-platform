import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { AdminDate } from "../components/admin/AdminUserFields.jsx";
import { AdminInterviewPagination, AdminInterviewRequestStatus, InterviewStatusBadge } from "../components/admin/AdminInterviewFields.jsx";
import { adminButton, adminCard, adminInput, formatAdminNumber, STATUS_LABELS } from "../components/admin/adminInterviewPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import {
  EVALUATION_SORT_LABELS, EVALUATION_STATUSES, evaluationScoreText, getAdminEvaluations, parseEvaluationScore, RATING_LABELS,
} from "../services/adminEvaluationsService.js";
import { isAdminInterviewId } from "../services/adminInterviewsService.js";
import { ADMIN_EVALUATIONS_PATH, DEFAULT_EVALUATION_QUERY, restoreEvaluationQuery } from "./adminEvaluationNavigation.js";

const columns = ["Interview", "Owner", "Evaluation status", "Overall score", "Performance rating",
  "Evaluation attempts", "Model", "Interview completion date", "Evaluation completion date", "Actions"];
const cell = "px-3 py-3 wrap-anywhere";
const filterClass = "flex min-w-0 flex-col gap-1.5 text-sm font-medium";
const draftFor = ({ search, minScore, maxScore, interviewId, userId }) => ({
  search, minScore: evaluationScoreText(minScore), maxScore: evaluationScoreText(maxScore), interviewId: interviewId ?? "", userId: userId ?? "",
});

function SelectFilter({ label, value, options, onChange, all = false }) {
  return <label className={filterClass}>
    {label}
    <select className={adminInput} value={value ?? ""} onChange={(event) => onChange(event.target.value || undefined)}>
      {all && <option value="">All</option>}
      {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>;
}

function EvaluationTable({ rows, returnKey, onOpen }) {
  return <div role="region" aria-label="Evaluation listing" tabIndex={0} className="theme-focus-ring overflow-x-auto">
    <table className="w-full min-w-[74rem] text-left text-sm">
      <caption className="sr-only">Administrator evaluations</caption>
      <thead className="theme-inset-surface theme-text-secondary"><tr>
        {columns.map((label) => <th key={label} scope="col" className="px-3 py-2">{label}</th>)}
      </tr></thead>
      <tbody className="divide-y theme-dividers">
        {rows.map((row) => <tr key={row.id} className="theme-hover-surface">
          <th scope="row" className={cell + " font-semibold"}>
            {row.interview ? row.interview.title ?? "Title unavailable" : "Interview unavailable"}
          </th>
          <td className={cell}>{row.owner ? <>
            <div>{row.owner.name ?? "Name unavailable"}</div>
            <div className="theme-text-secondary text-xs">{row.owner.email ?? "Email unavailable"}</div>
          </> : "Owner unavailable"}</td>
          <td className={cell}><InterviewStatusBadge status={row.evaluationStatus} /></td>
          <td className={cell}>{row.overallScore === null ? "Unavailable" : formatAdminNumber(row.overallScore) + " / 100"}</td>
          <td className={cell}>{RATING_LABELS[row.performanceRating] ?? "Unavailable"}</td>
          <td className={cell}>{formatAdminNumber(row.evaluationAttemptCount)}</td>
          <td className={cell}>{row.evaluationModel ?? "Unavailable"}</td>
          <td className={cell}><AdminDate value={row.completedAt} /></td>
          <td className={cell}><AdminDate value={row.evaluationCompletedAt} /></td>
          <td className={cell}><Link className={adminButton} to={ADMIN_EVALUATIONS_PATH + "/" + row.id}
            state={{ evaluationReturnKey: returnKey }} onClick={onOpen}>View Details</Link></td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function EvaluationListing({ capability, initialQuery, returnKey, saveReturn }) {
  const [settings, setSettings] = useState(initialQuery);
  const [draft, setDraft] = useState(() => draftFor(initialQuery));
  const search = draft.search.trim();
  const query = useMemo(() => ({
    ...settings, minScore: parseEvaluationScore(draft.minScore), maxScore: parseEvaluationScore(draft.maxScore),
    interviewId: draft.interviewId.trim().toLowerCase() || undefined, userId: draft.userId.trim().toLowerCase() || undefined,
  }), [settings, draft.minScore, draft.maxScore, draft.interviewId, draft.userId]);
  const { minScore, maxScore, interviewId, userId } = query;
  const invalidScore = Number.isNaN(minScore) || Number.isNaN(maxScore) || minScore > maxScore;
  const invalidInterviewId = Boolean(interviewId && !isAdminInterviewId(interviewId));
  const invalidUserId = Boolean(userId && !isAdminInterviewId(userId));
  const invalid = invalidScore || invalidInterviewId || invalidUserId;
  const debouncing = settings.search !== search;
  useEffect(() => {
    if (!debouncing) return;
    const timer = setTimeout(() => setSettings((previous) => ({ ...previous, search, page: 1 })), 400);
    return () => clearTimeout(timer);
  }, [debouncing, search]);

  const read = useCallback((signal) => getAdminEvaluations({ ...query, capability, signal }), [query, capability]);
  const ready = !invalid && !debouncing;
  const request = useAdminRead(read, capability, { enabled: ready });
  const { data, loading, load } = request;
  const change = (patch) => setSettings((previous) => ({ ...previous, page: 1, ...patch }));
  const changeDraft = (field, value) => {
    const cleaned = [...value.replace(/[\p{Cc}\p{Cs}]/gu, "")].slice(0, 100).join("");
    setDraft((previous) => ({ ...previous, [field]: cleaned }));
    if (field !== "search" && settings.page !== 1) change({});
  };
  const filtering = Boolean(search || settings.evaluationStatus || settings.performanceRating ||
    draft.minScore || draft.maxScore || interviewId || userId);
  const textFilters = [
    ["search", "Search interview titles", false, undefined],
    ["minScore", "Minimum score", invalidScore, "evaluation-score-error"],
    ["maxScore", "Maximum score", invalidScore, "evaluation-score-error"],
    ["interviewId", "Interview ID", invalidInterviewId, "evaluation-id-error"],
    ["userId", "Owner ID", invalidUserId, "evaluation-id-error"],
  ];

  return <section aria-labelledby="evaluation-management" className="min-w-0 space-y-6 theme-text-primary">
    <div className="theme-welcome-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5 sm:p-6">
      <h2 id="evaluation-management" className="text-2xl font-bold tracking-tight sm:text-3xl">Evaluation Management</h2>
      <button type="button" className={adminButton} onClick={load} disabled={!ready || loading}>Refresh evaluations</button>
    </div>
    {ready && <AdminInterviewRequestStatus label="evaluations" {...request} />}
    <section aria-label="Evaluations" aria-busy={ready && loading} className={adminCard}>
      <div className="flex flex-wrap items-end gap-3 p-4">
        {textFilters.map(([field, label, erroneous, description]) => <label key={field} className={filterClass}>
          {label}
          <input className={adminInput} type={field === "search" ? "search" : "text"}
            inputMode={field.endsWith("Score") ? "decimal" : undefined}
            value={draft[field]} aria-invalid={erroneous} aria-describedby={erroneous ? description : undefined}
            onChange={(event) => changeDraft(field, event.target.value)} />
        </label>)}
        <SelectFilter label="Evaluation status" value={settings.evaluationStatus} all
          options={EVALUATION_STATUSES.map((status) => [status, STATUS_LABELS[status]])}
          onChange={(evaluationStatus) => change({ evaluationStatus })} />
        <SelectFilter label="Performance rating" value={settings.performanceRating} all
          options={Object.entries(RATING_LABELS)} onChange={(performanceRating) => change({ performanceRating })} />
        <SelectFilter label="Sort by" value={settings.sortBy} options={Object.entries(EVALUATION_SORT_LABELS)}
          onChange={(sortBy) => change({ sortBy })} />
        <SelectFilter label="Sort order" value={settings.sortOrder} options={[["desc", "Descending"], ["asc", "Ascending"]]}
          onChange={(sortOrder) => change({ sortOrder })} />
        <button type="button" className={adminButton} disabled={!filtering} onClick={() => {
          setDraft(draftFor(DEFAULT_EVALUATION_QUERY));
          change({ search: "", evaluationStatus: undefined, performanceRating: undefined });
        }}>Clear Filters</button>
        {invalidScore && <p id="evaluation-score-error" role="alert" className="basis-full text-sm theme-text-error">
          Enter decimal scores from 0 to 100 with the minimum at or below the maximum.
        </p>}
        {(invalidInterviewId || invalidUserId) && <p id="evaluation-id-error" role="alert" className="basis-full text-sm theme-text-error">
          Enter a 24-character hexadecimal ID.
        </p>}
      </div>
      <EvaluationTable rows={data?.evaluations ?? []} returnKey={returnKey}
        onOpen={() => saveReturn({ key: returnKey, capability, query })} />
      {data?.evaluations.length === 0 && <p className="theme-text-secondary p-6 text-center text-sm">
        {query.page > Math.max(1, data.pagination.totalPages) ? "No evaluations on this page." :
          filtering ? "No evaluations match your filters." : "No evaluations are available."}
      </p>}
      <AdminInterviewPagination label="Evaluation pagination" pageSizeLabel="Evaluations per page" data={data} query={query}
        onChange={(next) => change(next)} />
    </section>
  </section>;
}

export default function AdminEvaluationsPage() {
  const { capability, evaluationReturn, setEvaluationReturn } = useOutletContext();
  const location = useLocation();
  const initialQuery = restoreEvaluationQuery(evaluationReturn, location.key, capability) ??
    restoreEvaluationQuery(evaluationReturn, location.state?.evaluationReturnKey, capability) ?? DEFAULT_EVALUATION_QUERY;
  return <EvaluationListing key={location.key} capability={capability} initialQuery={initialQuery}
    returnKey={location.key} saveReturn={setEvaluationReturn} />;
}
