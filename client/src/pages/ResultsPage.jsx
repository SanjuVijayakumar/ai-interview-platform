import { useLayoutEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { getResultPage } from "../services/resultService.js";
import { logoutUser } from "../services/authService.js";

const statusLabels = {
  "not-requested": "Evaluation not started",
  pending: "Evaluation in progress",
  completed: "Evaluation ready",
  failed: "Evaluation needs a retry",
};
const PAGE_LIMIT = 25;
const MAX_PAGE = 1 + Math.floor(10_000 / PAGE_LIMIT);
const paginationButton = "min-h-10 rounded-lg border theme-border px-3 text-sm font-semibold theme-text-primary theme-hover-surface focus-visible:outline-none focus-visible:ring-2 theme-focus-ring disabled:opacity-50";

function formatDate(value) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

function isCurrentResultCapability(capability) {
  try {
    return typeof capability?.fetch === "function" && capability.isCurrent() === true;
  } catch {
    return false;
  }
}

function isTerminatedResultRequest(error) {
  return error?.status === 401 || ["unauthorized", "stale-session", "cancelled"].includes(error?.category);
}

export function CapabilityBoundResultsPage({ capability }) {
  const [origin] = useState(() => capability);
  if (capability !== origin || !isCurrentResultCapability(origin)) {
    return <p role="alert">The authentication session for your results is unavailable.</p>;
  }
  return <ResultsLifecycle capability={origin} />;
}

function ResultsPage() {
  return <ResultsLifecycle />;
}

function ResultsLifecycle({ capability }) {
  const navigate = useNavigate();
  const [list, setList] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const isActive = () => !controller.signal.aborted && (!capability || isCurrentResultCapability(capability));
    async function loadResults() {
      if (!isActive()) return;
      let movedPage = false;
      try {
        const options = { ...(capability ? { capability } : {}), signal: controller.signal };
        const data = await getResultPage({ page, limit: PAGE_LIMIT }, options);
        if (!isActive()) return;
        const lastPage = Math.max(1, data.pagination.totalPages);
        if (!data.count && page > lastPage) {
          movedPage = true;
          setPage(lastPage);
          return;
        }
        setList(data);
      } catch (requestError) {
        if (!isActive()) return;
        if (capability) {
          if (!isTerminatedResultRequest(requestError)) {
            setError(requestError.status === 403
              ? "You do not have permission to view these results."
              : "Your results could not be loaded.");
          }
          return;
        }
        if (requestError.status === 401) {
          logoutUser();
          navigate("/login", { replace: true });
          return;
        }
        setError(requestError.message || "Your results could not be loaded.");
      } finally {
        if (isActive() && !movedPage) setLoading(false);
      }
    }
    queueMicrotask(loadResults);
    return () => controller.abort();
  }, [capability, navigate, page, reload]);

  const retryLoading = () => {
    setLoading(true);
    setError("");
    setReload((count) => count + 1);
  };
  const goToPage = (nextPage) => {
    setLoading(true);
    setError("");
    setPage(nextPage);
  };
  const results = list?.results ?? [];

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 sm:space-y-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.16em] theme-text-accent">YOUR PROGRESS</p>
          <h1 className="mb-2 font-[Manrope,sans-serif] text-2xl font-bold tracking-tight theme-text-primary sm:text-3xl">Interview Results</h1>
          <p className="mb-0 max-w-2xl text-sm leading-6 theme-text-secondary">Review completed practice sessions and their saved AI evaluations.</p>
          {list && !loading && !error && (
            <p className="mt-2 text-sm theme-text-secondary" aria-live="polite">
              {list.pagination.totalRecords} {list.pagination.totalRecords === 1 ? "result" : "results"}
            </p>
          )}
        </div>
        <Link to="/interviews" className="inline-flex min-h-11 w-fit items-center justify-center rounded-xl border theme-border theme-card-surface px-4 py-2.5 text-sm font-semibold theme-text-primary transition theme-hover-surface focus-visible:outline-none focus-visible:ring-2 theme-focus-ring">Browse interviews</Link>
      </header>

      {loading ? (
        <section className="space-y-3" role="status" aria-live="polite" aria-label="Loading interview results">
          {[0, 1, 2].map((item) => <div key={item} className="h-28 animate-pulse rounded-2xl border theme-border theme-card-surface" />)}
          <span className="sr-only">Loading interview results...</span>
        </section>
      ) : error ? (
        <section className="rounded-2xl border theme-border-error theme-error-surface p-6 text-center" role="alert">
          <h2 className="mb-2 font-[Manrope,sans-serif] text-lg font-bold theme-text-primary">Results unavailable</h2>
          <p className="mb-5 text-sm theme-text-error">{error}</p>
          <button type="button" onClick={retryLoading} className="inline-flex min-h-10 items-center justify-center rounded-xl theme-primary-button px-4 py-2.5 text-sm font-semibold theme-text-primary focus-visible:outline-none focus-visible:ring-2 theme-focus-ring">Try again</button>
        </section>
      ) : results.length === 0 ? (
        <section className="rounded-2xl border theme-border theme-card-surface px-6 py-12 text-center sm:px-10">
          <span className="mx-auto mb-4 grid h-14 w-14 place-items-center rounded-2xl theme-accent-soft-surface theme-text-accent" aria-hidden="true">◎</span>
          <h2 className="mb-2 font-[Manrope,sans-serif] text-xl font-bold theme-text-primary">No interview results yet</h2>
          <p className="mx-auto mb-6 max-w-lg text-sm leading-6 theme-text-secondary">Complete a mock interview to find its saved session and evaluation here.</p>
          <Link to="/interviews" className="inline-flex min-h-11 items-center justify-center rounded-xl theme-primary-button px-5 py-3 text-sm font-bold theme-text-primary focus-visible:outline-none focus-visible:ring-2 theme-focus-ring">Choose an interview</Link>
        </section>
      ) : (
        <section className="space-y-3" aria-label="Saved interview results">
          {results.map((result) => {
            const isCompleted = result.status === "completed";
            const evaluationStatus = result.evaluationStatus || "not-requested";
            const href = isCompleted ? `/results/${result._id}` : `/mock-session/${result._id}`;
            const title = result.interview?.title || "Mock interview session";
            return (
              <Link key={result._id} to={href} className="group flex flex-col gap-4 rounded-2xl border theme-border theme-card-surface p-5 shadow-sm transition theme-hover-border theme-hover-surface focus-visible:outline-none focus-visible:ring-2 theme-focus-ring sm:flex-row sm:items-center sm:justify-between sm:p-6">
                <div className="min-w-0">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide theme-text-muted">{isCompleted ? "Completed session" : "In progress"} <span aria-hidden="true">·</span> {formatDate(result.completedAt || result.startedAt || result.createdAt)}</p>
                  <h2 className="mb-1 truncate font-[Manrope,sans-serif] text-lg font-bold theme-text-primary">{title}</h2>
                  <p className="mb-0 text-sm theme-text-secondary">{result.totalQuestions ?? result.answers?.length ?? 0} questions</p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-3">
                  {isCompleted && <span className="rounded-full theme-accent-soft-surface px-3 py-1.5 text-xs font-semibold theme-text-accent">{statusLabels[evaluationStatus] || "Evaluation status unavailable"}</span>}
                  {typeof result.overallScore === "number" && <span className="font-[Manrope,sans-serif] text-lg font-bold theme-text-primary">{result.overallScore}<span className="text-xs font-medium theme-text-muted"> / 100</span></span>}
                  <span className="text-sm font-semibold theme-text-accent">{isCompleted ? "View result" : "Resume session"}<span className="ml-2" aria-hidden="true">→</span></span>
                </div>
              </Link>
            );
          })}
        </section>
      )}
      {list?.pagination.totalPages > 1 && (
        <nav aria-label="Result pagination" className="flex flex-wrap items-center justify-center gap-3">
          <button type="button" className={paginationButton} disabled={loading || page <= 1}
            onClick={() => goToPage(page - 1)}>Previous page</button>
          <span className="text-sm theme-text-secondary" aria-live="polite">
            Page {page} of {list.pagination.totalPages}
          </span>
          <button type="button" className={paginationButton}
            disabled={loading || page >= Math.min(list.pagination.totalPages, MAX_PAGE)}
            onClick={() => goToPage(page + 1)}>Next page</button>
          {page >= MAX_PAGE && list.pagination.totalPages > MAX_PAGE && (
            <p className="basis-full text-center text-sm theme-text-secondary">You’ve reached the last available page.</p>
          )}
        </nav>
      )}
    </div>
  );
}

export default ResultsPage;
