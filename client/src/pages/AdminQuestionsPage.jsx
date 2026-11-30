import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useOutletContext } from "react-router-dom";
import { AdminDate } from "../components/admin/AdminUserFields.jsx";
import { AdminInterviewPagination, AdminInterviewRequestStatus } from "../components/admin/AdminInterviewFields.jsx";
import { adminButton, adminCard, adminInput, formatAdminNumber } from "../components/admin/adminInterviewPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import { INTERVIEW_DIFFICULTIES, isAdminInterviewId } from "../services/adminInterviewsService.js";
import { getAdminQuestions } from "../services/adminQuestionsService.js";
import {
  ADMIN_QUESTIONS_PATH, DEFAULT_QUESTION_QUERY, questionRequestQuery, restoreQuestionQuery,
} from "./adminQuestionNavigation.js";

const columns = [
  ["questionText", "Question"], [null, "Category"], ["difficulty", "Difficulty"], [null, "Interview"],
  [null, "Owner"], [null, "Order"], ["createdAt", "Creation date"], [null, "Actions"],
];
const filterText = (value) => Array.from(value.replace(/[\p{Cc}\p{Cs}]/gu, "")).slice(0, 100).join("");
const cell = "px-3 py-3 wrap-anywhere";
const draftFor = ({ search, category, interviewId }) => ({ search, category, interviewId });

function QuestionsTable({ rows, query, onSort, onOpen, returnKey }) {
  return <div role="region" aria-label="Question listing" tabIndex={0} className="theme-focus-ring overflow-x-auto">
    <table className="w-full min-w-[64rem] table-fixed text-left text-sm">
      <caption className="sr-only">Administrator questions</caption>
      <thead className="theme-inset-surface theme-text-secondary"><tr>
        {columns.map(([field, label]) => {
          const sorted = field && query.sortBy === field;
          return <th key={label} scope="col" className={field === "questionText" ? "w-1/4 px-3 py-2" : "px-3 py-2"}
            aria-sort={sorted ? (query.sortOrder === "asc" ? "ascending" : "descending") : undefined}>
            {field ? <button type="button" onClick={() => onSort(field)}
              className="theme-focus-ring inline-flex min-h-11 items-center gap-1 rounded-md text-left font-semibold">
              {label}<span aria-hidden="true">{sorted ? (query.sortOrder === "asc" ? "↑" : "↓") : "↕"}</span>
            </button> : label}
          </th>;
        })}
      </tr></thead>
      <tbody className="divide-y theme-dividers">
        {rows.map((row) => <tr key={row.id} className="theme-hover-surface">
          <th scope="row" className={cell + " font-semibold"}>
            <span className="line-clamp-3">{row.questionText ?? "Question text unavailable"}</span>
          </th>
          <td className={cell}>{row.category ?? "Unavailable"}</td>
          <td className={cell}>{row.difficulty ?? "Unavailable"}</td>
          <td className={cell}>{row.interview ? row.interview.title ?? "Title unavailable" : "Interview unavailable"}</td>
          <td className={cell}>{row.owner ? <>
            <div>{row.owner.name ?? "Name unavailable"}</div>
            <div className="theme-text-secondary text-xs">{row.owner.email ?? "Email unavailable"}</div>
          </> : "Owner unavailable"}</td>
          <td className={cell}>{formatAdminNumber(row.order)}</td>
          <td className={cell}><AdminDate value={row.createdAt} /></td>
          <td className={cell}><Link className={adminButton}
            to={ADMIN_QUESTIONS_PATH + "/" + row.id} state={{ questionReturnKey: returnKey }} onClick={onOpen}>
            View Details
          </Link></td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function AdminQuestions({ capability, initialQuery, returnKey, saveReturn }) {
  const [query, setQuery] = useState(initialQuery);
  const [draft, setDraft] = useState(() => draftFor(initialQuery));
  const search = draft.search.trim();
  const category = draft.category.trim();
  const interviewId = draft.interviewId.trim().toLowerCase();
  const invalidInterview = Boolean(interviewId && !isAdminInterviewId(interviewId));
  const debouncing = search !== query.search || category !== query.category || interviewId !== query.interviewId;
  useEffect(() => {
    if (!debouncing || invalidInterview) return;
    const timer = setTimeout(() => setQuery((previous) => ({ ...previous, search, category, interviewId, page: 1 })), 400);
    return () => clearTimeout(timer);
  }, [debouncing, invalidInterview, search, category, interviewId]);

  const read = useCallback((signal) => getAdminQuestions({
    ...questionRequestQuery(query), capability, signal,
  }), [query, capability]);
  const request = useAdminRead(read, capability, { enabled: !debouncing && !invalidInterview });
  const { data, loading, load } = request;
  const changeFilter = (change) => setQuery((previous) => ({ ...previous, ...change, page: 1 }));
  const filtering = query.search || query.category || query.difficulty || query.interviewId;
  const outOfRange = data && query.page > Math.max(1, data.pagination.totalPages);
  const textFilter = (field, value) => setDraft((previous) => ({ ...previous, [field]: filterText(value) }));

  return <section aria-labelledby="question-management" className="min-w-0 space-y-6 theme-text-primary">
    <div className="theme-welcome-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5 sm:p-6">
      <h2 id="question-management" className="text-2xl font-bold tracking-tight sm:text-3xl">Question Management</h2>
      <button className={adminButton} type="button" onClick={load} disabled={loading}>Refresh questions</button>
    </div>
    {!invalidInterview && <AdminInterviewRequestStatus label="questions" {...request} />}
    <section aria-label="Questions" aria-busy={loading && !invalidInterview} className={adminCard}>
      <div className="flex flex-wrap items-end gap-3 p-4">
        <label className="flex min-w-0 flex-[1_1_14rem] flex-col gap-1.5 text-sm font-medium">
          Search question text
          <input className={adminInput} type="search" value={draft.search}
            onChange={(event) => textFilter("search", event.target.value)} />
        </label>
        <label className="flex min-w-0 flex-[1_1_12rem] flex-col gap-1.5 text-sm font-medium">
          Category (exact match)
          <input className={adminInput} value={draft.category}
            onChange={(event) => textFilter("category", event.target.value)} />
        </label>
        <label className="flex min-w-0 flex-[1_1_12rem] flex-col gap-1.5 text-sm font-medium">
          Interview ID
          <input className={adminInput} value={draft.interviewId} aria-invalid={invalidInterview}
            aria-describedby={invalidInterview ? "question-interview-error" : undefined}
            onChange={(event) => textFilter("interviewId", event.target.value)} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Difficulty
          <select className={adminInput} value={query.difficulty} onChange={(event) => changeFilter({ difficulty: event.target.value })}>
            <option value="">All</option>
            {INTERVIEW_DIFFICULTIES.map((level) => <option key={level}>{level}</option>)}
          </select>
        </label>
        <button className={adminButton} type="button" disabled={!filtering && !Object.values(draft).some(Boolean)}
          onClick={() => {
            const cleared = draftFor(DEFAULT_QUESTION_QUERY);
            setDraft(cleared);
            changeFilter({ ...cleared, difficulty: "" });
          }}>Clear Filters</button>
        {invalidInterview && <p id="question-interview-error" role="alert" className="basis-full text-sm theme-text-error">
          Enter a 24-character hexadecimal interview ID.
        </p>}
      </div>
      <QuestionsTable rows={data?.questions ?? []} query={query} returnKey={returnKey}
        onOpen={() => saveReturn({ key: returnKey, capability, query })}
        onSort={(sortBy) => changeFilter({ sortBy, sortOrder: query.sortBy === sortBy && query.sortOrder === "asc" ? "desc" : "asc" })} />
      {data?.questions.length === 0 && <p className="theme-text-secondary p-6 text-center text-sm">
        {outOfRange ? "No questions on this page." : filtering ? "No questions match your filters." : "No questions are available."}
      </p>}
      <AdminInterviewPagination label="Question pagination" pageSizeLabel="Questions per page" data={data} query={query}
        onChange={(next) => setQuery((previous) => ({ ...previous, ...next }))} />
    </section>
  </section>;
}

export default function AdminQuestionsPage() {
  const { capability, questionReturn, setQuestionReturn } = useOutletContext();
  const location = useLocation();
  const initialQuery = restoreQuestionQuery(questionReturn, location.key, capability) ??
    restoreQuestionQuery(questionReturn, location.state?.questionReturnKey, capability) ?? DEFAULT_QUESTION_QUERY;
  return <AdminQuestions key={location.key} capability={capability} initialQuery={initialQuery}
    returnKey={location.key} saveReturn={setQuestionReturn} />;
}
