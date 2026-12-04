import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import InterviewPracticeStatusBadge from "../components/InterviewPracticeStatusBadge.jsx";
import { createInterview, deleteInterview, getInterviewPage, updateInterview } from "../services/interviewService.js";

const blankForm = { title: "", category: "", difficulty: "Beginner", status: "scheduled" };
const difficulties = ["Beginner", "Intermediate", "Advanced"];
const statuses = ["scheduled", "in-progress", "completed"];
const PAGE_LIMIT = 25;
const MAX_PAGE = 1 + Math.floor(10_000 / PAGE_LIMIT);
const paginationButton = "min-h-10 rounded-lg border theme-border px-3 text-sm font-semibold theme-text-primary theme-hover-surface focus-visible:outline-none focus-visible:ring-2 theme-focus-ring disabled:opacity-50";

function formatDate(value) {
  if (!value || Number.isNaN(new Date(value).getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function displayStatus(status) {
  return status?.replaceAll("-", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) || "Scheduled";
}

function isCurrentCapability(capability) {
  try {
    return capability !== null && typeof capability === "object" &&
      typeof capability.fetch === "function" && capability.isCurrent() === true;
  } catch {
    return false;
  }
}

function mutationFeedback(error, action) {
  if (error.category === "unauthorized" || error.category === "stale-session") return null;
  if (error.category === "http-error") {
    if (error.status === 400) return { message: "The interview details were rejected. Check the values and try again." };
    if (error.status === 403) return { message: `You don't have permission to ${action} this interview.` };
    if (error.status === 404) return { message: "This interview is no longer available.", reload: true };
    if (error.status === 409) return { message: "This interview changed. Reload the list before trying again.", reload: true };
  }
  const outcome = action === "delete" ? "deleted" : "saved";
  return { message: `We couldn't confirm whether the interview was ${outcome}. Reload the list to check before trying again.`, reload: true };
}

export function CapabilityBoundInterviewsPage({ capability }) {
  const [originatingCapability] = useState(() => capability);
  if (capability !== originatingCapability || !isCurrentCapability(originatingCapability)) {
    return <p role="alert" className="theme-text-error">Your interview session is unavailable.</p>;
  }
  return <InterviewsLifecycle capability={originatingCapability} />;
}

function InterviewsPage() {
  return <InterviewsLifecycle />;
}

function InterviewsLifecycle({ capability }) {
  const [list, setList] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [difficultyFilter, setDifficultyFilter] = useState("all");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingInterview, setEditingInterview] = useState(null);
  const [form, setForm] = useState(blankForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [deletingIds, setDeletingIds] = useState(() => new Set());
  const [deleteError, setDeleteError] = useState("");
  const [formRecovery, setFormRecovery] = useState(false);
  const lifecycleRef = useRef(null);
  const queryRef = useRef({ page: 1, limit: PAGE_LIMIT, search: "", difficulty: undefined });
  const interviews = list?.interviews ?? [];

  useLayoutEffect(() => {
    const lifecycle = { controller: new AbortController(), list: null, searchTimer: null, saving: false, deleting: new Set() };
    lifecycleRef.current = lifecycle;
    return () => {
      lifecycleRef.current = null;
      lifecycle.controller.abort();
      lifecycle.list?.abort();
      clearTimeout(lifecycle.searchTimer);
    };
  }, [capability]);

  const isActive = useCallback((lifecycle) => (
    Boolean(lifecycle && lifecycleRef.current === lifecycle &&
      !lifecycle.controller.signal.aborted && (!capability || isCurrentCapability(capability)))
  ), [capability]);

  const loadInterviews = useCallback(async (afterMutation = false, changes = {}) => {
    const lifecycle = lifecycleRef.current;
    if (!isActive(lifecycle) || lifecycle.searchTimer !== null) return;
    const read = new AbortController();
    lifecycle.list?.abort();
    lifecycle.list = read;
    queryRef.current = { ...queryRef.current, ...changes };
    const canApply = () => isActive(lifecycle) && lifecycle.list === read && !read.signal.aborted;
    setLoading(true);
    setLoadError("");
    setDeleteError("");
    try {
      const options = { ...(capability ? { capability } : {}), signal: read.signal };
      let data = await getInterviewPage(queryRef.current, options);
      while (canApply() && data.pagination.page > Math.max(1, data.pagination.totalPages)) {
        // A deletion or filter-changing edit can remove the last record on a page.
        queryRef.current = { ...queryRef.current, page: Math.max(1, data.pagination.totalPages) };
        data = await getInterviewPage(queryRef.current, options);
      }
      if (canApply()) setList(data);
    } catch (error) {
      if (!canApply()) return;
      if (capability && ["unauthorized", "stale-session", "cancelled"].includes(error.category)) return;
      const fallback = "We couldn't load your interviews. Please try again.";
      if (!capability) setLoadError(error.message || fallback);
      else setLoadError(afterMutation ? "Your change succeeded, but the interview list couldn't be refreshed." : fallback);
    } finally {
      if (canApply()) setLoading(false);
    }
  }, [capability, isActive]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void loadInterviews(); });
    return () => { active = false; };
  }, [loadInterviews]);

  const changeSearch = (value) => {
    setSearch(value);
    const lifecycle = lifecycleRef.current;
    if (!isActive(lifecycle)) return;
    clearTimeout(lifecycle.searchTimer);
    lifecycle.list?.abort();
    setLoading(true);
    setLoadError("");
    lifecycle.searchTimer = setTimeout(() => {
      lifecycle.searchTimer = null;
      void loadInterviews(false, { search: value.trim(), page: 1 });
    }, 300);
  };

  const changeDifficulty = (value) => {
    const lifecycle = lifecycleRef.current;
    if (!isActive(lifecycle)) return;
    setDifficultyFilter(value);
    clearTimeout(lifecycle.searchTimer);
    lifecycle.searchTimer = null;
    void loadInterviews(false, { difficulty: value === "all" ? undefined : value, search: search.trim(), page: 1 });
  };

  const openCreate = () => {
    if (lifecycleRef.current?.saving) return;
    setEditingInterview(null);
    setForm(blankForm);
    setFormError("");
    setFormRecovery(false);
    setModalOpen(true);
  };

  const openEdit = (interview) => {
    if (lifecycleRef.current?.saving) return;
    setEditingInterview(interview);
    setForm({
      title: interview.title || "",
      category: interview.category || "",
      difficulty: interview.difficulty || "Beginner",
      status: interview.status || "scheduled",
    });
    setFormError("");
    setFormRecovery(false);
    setModalOpen(true);
  };

  const closeModal = () => {
    if (saving || lifecycleRef.current?.saving) return;
    setModalOpen(false);
    setFormError("");
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const lifecycle = lifecycleRef.current;
    if (!isActive(lifecycle) || lifecycle?.saving) return;
    setFormError("");
    setFormRecovery(false);
    const title = form.title.trim();
    const category = form.category.trim();
    if (!title || !category) {
      setFormError("Enter an interview title and category.");
      return;
    }
    if (!difficulties.includes(form.difficulty)) {
      setFormError("Choose a valid difficulty.");
      return;
    }
    if (editingInterview && !statuses.includes(form.status)) {
      setFormError("Choose a valid interview status.");
      return;
    }

    const id = editingInterview?._id;
    const payload = { title, category, difficulty: form.difficulty };
    if (editingInterview) payload.status = form.status;
    if (lifecycle) lifecycle.saving = true;
    setSaving(true);
    try {
      if (capability) {
        const options = { capability, signal: lifecycle.controller.signal };
        if (editingInterview) await updateInterview(id, payload, options);
        else await createInterview(payload, options);
      } else if (editingInterview) {
        await updateInterview(editingInterview._id, payload);
      } else {
        await createInterview(payload);
      }
      if (!isActive(lifecycle)) return;
      setModalOpen(false);
      setNotice(editingInterview ? "Interview updated." : "Interview created.");
      await loadInterviews(true, editingInterview ? {} : { page: 1 });
    } catch (error) {
      if (!isActive(lifecycle)) return;
      if (capability) {
        const feedback = mutationFeedback(error, "save");
        if (feedback) {
          setFormError(feedback.message);
          setFormRecovery(Boolean(feedback.reload));
        }
      } else setFormError(error.message || "We couldn't save this interview. Please try again.");
    } finally {
      if (isActive(lifecycle)) {
        if (lifecycle) lifecycle.saving = false;
        setSaving(false);
      }
    }
  };

  const handleDelete = async (interview) => {
    const lifecycle = lifecycleRef.current;
    const id = interview._id;
    if (!isActive(lifecycle) || lifecycle?.deleting.has(id)) return;
    if (lifecycle) lifecycle.deleting.add(id);
    const confirmed = window.confirm(`Delete “${interview.title}”? This action cannot be undone.`);
    if (!confirmed || !isActive(lifecycle)) {
      lifecycle?.deleting.delete(id);
      return;
    }
    setDeletingIds(new Set(lifecycle ? lifecycle.deleting : [id]));
    setDeleteError("");
    setNotice("");
    try {
      if (capability) await deleteInterview(id, { capability, signal: lifecycle.controller.signal });
      else await deleteInterview(id);
      if (!isActive(lifecycle)) return;
      setNotice("Interview deleted.");
      await loadInterviews(true);
    } catch (error) {
      if (!isActive(lifecycle)) return;
      if (capability) {
        const feedback = mutationFeedback(error, "delete");
        if (feedback) setDeleteError(feedback.message);
      } else setLoadError(error.message || "We couldn't delete this interview. Please try again.");
    } finally {
      if (isActive(lifecycle)) {
        lifecycle?.deleting.delete(id);
        setDeletingIds(new Set(lifecycle?.deleting));
      }
    }
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      <section className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.16em] theme-text-accent">PRACTICE LIBRARY</p>
          <h1 className="mb-2 font-[Manrope,sans-serif] text-2xl font-bold tracking-tight theme-text-primary sm:text-3xl">My interviews</h1>
          <p className="mb-0 max-w-2xl text-sm leading-6 theme-text-secondary">Create and manage your interview practice sessions in one place.</p>
        </div>
        <button type="button" onClick={openCreate} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl theme-primary-button px-5 py-3 text-sm font-semibold theme-text-primary shadow-sm theme-shadow-green transition theme-hover-primary focus-visible:outline-none focus-visible:ring-2 theme-focus-ring focus-visible:ring-offset-2">
          <svg aria-hidden="true" className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
          Create interview
        </button>
      </section>

      {notice && <p className="mb-0 rounded-xl border theme-border-success theme-success-surface px-4 py-3 text-sm theme-text-success" role="status">{notice}</p>}
      {deleteError && (
        <section className="rounded-xl border theme-border-error theme-error-surface p-4" role="alert">
          <p className="mb-2 text-sm theme-text-error">{deleteError}</p>
          <button type="button" onClick={() => loadInterviews()} className="text-sm font-semibold theme-text-accent">Reload interviews</button>
        </section>
      )}

      <section className="rounded-2xl border theme-border theme-card-surface p-5 shadow-sm sm:p-6" aria-label="Interview list controls">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <p className="mb-1 text-sm font-medium theme-text-secondary">Total interviews</p>
            <p className="mb-0 font-[Manrope,sans-serif] text-3xl font-bold tracking-tight theme-text-primary" aria-live="polite">{loading ? "…" : loadError ? "—" : list?.totalInterviews}</p>
            {list && !loading && !loadError && (
              <p className="mt-1 text-sm theme-text-secondary" aria-live="polite">
                {list.pagination.totalRecords} matching {list.pagination.totalRecords === 1 ? "interview" : "interviews"}
              </p>
            )}
          </div>
          <div className="grid w-full gap-3 sm:max-w-xl sm:grid-cols-[minmax(0,1fr)_190px]">
            <label className="relative block">
              <span className="sr-only">Search interviews by title</span>
              <svg aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 theme-text-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
              <input type="search" maxLength={100} value={search} onChange={(event) => changeSearch(event.target.value)} placeholder="Search by title" className="h-11 w-full rounded-xl border theme-border theme-card-surface pl-10 pr-3 text-sm theme-text-primary outline-none transition placeholder:theme-text-muted theme-input-focus focus:ring-2 theme-input-focus" />
            </label>
            <label>
              <span className="sr-only">Filter by difficulty</span>
              <select value={difficultyFilter} onChange={(event) => changeDifficulty(event.target.value)} className="h-11 w-full rounded-xl border theme-border theme-card-surface px-3 text-sm theme-text-primary outline-none transition theme-input-focus focus:ring-2 theme-input-focus">
                <option value="all">All difficulties</option>
                {difficulties.map((difficulty) => <option key={difficulty} value={difficulty}>{difficulty}</option>)}
              </select>
            </label>
          </div>
        </div>
      </section>

      {loadError ? (
        <section className="rounded-2xl border theme-border-error theme-error-surface p-6 text-center" role="alert">
          <p className="mb-4 text-sm theme-text-error">{loadError}</p>
          <button type="button" onClick={() => loadInterviews()} className="rounded-lg border theme-border-error theme-card-surface px-4 py-2 text-sm font-semibold theme-text-error transition theme-hover-error-surface">{capability ? "Reload interviews" : "Try again"}</button>
        </section>
      ) : loading ? (
        <section className="flex min-h-64 items-center justify-center gap-3 rounded-2xl border theme-border theme-card-surface text-sm theme-text-secondary" role="status">
          <span className="h-5 w-5 animate-spin rounded-full border-2 theme-border-highlight theme-spinner-active" />Loading your interviews…
        </section>
      ) : list?.totalInterviews === 0 ? (
        <section className="rounded-2xl border theme-border theme-card-surface px-6 py-12 text-center shadow-sm sm:px-10">
          <span className="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-2xl theme-accent-soft-surface theme-text-accent"><svg aria-hidden="true" className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18" /></svg></span>
          <h2 className="mb-2 font-[Manrope,sans-serif] text-xl font-bold theme-text-primary">Your practice starts here</h2>
          <p className="mx-auto mb-6 max-w-md text-sm leading-6 theme-text-secondary">Create your first interview to start building confidence for your next opportunity.</p>
          <button type="button" onClick={openCreate} className="rounded-xl theme-primary-button px-5 py-3 text-sm font-semibold theme-text-primary transition theme-hover-primary">Create your first interview</button>
        </section>
      ) : interviews.length === 0 ? (
        <section className="rounded-2xl border theme-border theme-card-surface px-6 py-12 text-center shadow-sm">
          <h2 className="mb-2 font-[Manrope,sans-serif] text-lg font-bold theme-text-primary">No matching interviews</h2>
          <p className="mb-0 text-sm theme-text-secondary">Try another title or difficulty filter.</p>
        </section>
      ) : (
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-2" aria-label="Interviews">
          {interviews.map((interview) => (
            <article key={interview._id} className="rounded-2xl border theme-border theme-card-surface p-5 shadow-sm transition-shadow hover:shadow-md sm:p-6">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                <div className="min-w-0">
                  <div className="mb-3 flex flex-wrap items-center gap-2">
                    <InterviewPracticeStatusBadge practiceStatus={interview.practiceStatus} />
                    <span className="rounded-full theme-inset-surface px-3 py-1 text-xs font-medium theme-text-secondary">{interview.difficulty}</span>
                  </div>
                  <h2 className="mb-1 break-words font-[Manrope,sans-serif] text-lg font-bold theme-text-primary">{interview.title}</h2>
                  <p className="mb-4 text-sm theme-text-secondary">{interview.category}</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs theme-text-secondary">
                    <span><span className="font-medium theme-text-secondary">Created</span> {formatDate(interview.createdAt)}</span>
                    {interview.startedAt && <span><span className="font-medium theme-text-secondary">Started</span> {formatDate(interview.startedAt)}</span>}
                    {interview.completedAt && <span><span className="font-medium theme-text-secondary">Completed</span> {formatDate(interview.completedAt)}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2 sm:flex-col">
                  <Link to={`/interviews/${encodeURIComponent(interview._id)}`} className="inline-flex min-h-9 items-center justify-center rounded-lg theme-primary-button px-3 py-2 text-xs font-semibold theme-text-primary shadow-sm theme-shadow-green transition theme-hover-primary focus-visible:outline-none focus-visible:ring-2 theme-focus-ring">View Details</Link>
                  <button type="button" onClick={() => openEdit(interview)} className="rounded-lg border theme-border px-3 py-2 text-xs font-semibold theme-text-primary transition theme-hover-border theme-hover-surface theme-hover-text-primary focus-visible:outline-none focus-visible:ring-2 theme-focus-ring">Edit</button>
                  <button type="button" onClick={() => handleDelete(interview)} disabled={deletingIds.has(interview._id)} className="rounded-lg border theme-border-error px-3 py-2 text-xs font-semibold theme-text-error transition theme-hover-error-surface focus-visible:outline-none focus-visible:ring-2 theme-focus-error-ring disabled:cursor-wait disabled:opacity-60">{deletingIds.has(interview._id) ? "Deleting…" : "Delete"}</button>
                </div>
              </div>
            </article>
          ))}
        </section>
      )}

      {list?.pagination.totalPages > 1 && (
        <nav aria-label="Interview pagination" className="flex flex-wrap items-center justify-center gap-3">
          <button type="button" className={paginationButton} disabled={loading || list.pagination.page <= 1}
            onClick={() => loadInterviews(false, { page: list.pagination.page - 1 })}>Previous page</button>
          <span className="text-sm theme-text-secondary" aria-live="polite">
            Page {list.pagination.page} of {list.pagination.totalPages}
          </span>
          <button type="button" className={paginationButton}
            disabled={loading || list.pagination.page >= Math.min(list.pagination.totalPages, MAX_PAGE)}
            onClick={() => loadInterviews(false, { page: list.pagination.page + 1 })}>Next page</button>
          {list.pagination.page >= MAX_PAGE && list.pagination.totalPages > MAX_PAGE && (
            <p className="basis-full text-center text-sm theme-text-secondary">Narrow your search to reach more interviews.</p>
          )}
        </nav>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto theme-modal-overlay p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) closeModal(); }}>
          <section role="dialog" aria-modal="true" aria-labelledby="interview-form-title" className="my-auto w-full max-w-lg rounded-2xl border theme-border theme-card-surface p-5 shadow-xl sm:p-7">
            <div className="mb-5 flex items-start justify-between gap-4">
              <div>
                <p className="mb-1 text-xs font-bold uppercase tracking-[0.14em] theme-text-accent">INTERVIEW DETAILS</p>
                <h2 id="interview-form-title" className="mb-0 font-[Manrope,sans-serif] text-xl font-bold theme-text-primary">{editingInterview ? "Edit interview" : "Create interview"}</h2>
              </div>
              <button type="button" onClick={closeModal} disabled={saving} aria-label="Close form" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg theme-text-secondary transition theme-hover-surface disabled:opacity-50"><svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
            </div>
            <form onSubmit={handleSubmit} className="space-y-4">
              <label className="block"><span className="mb-1.5 block text-sm font-semibold theme-text-primary">Interview title</span><input autoFocus required value={form.title} onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} placeholder="e.g. Frontend Developer Practice" className="h-11 w-full rounded-xl border theme-border px-3 text-sm outline-none transition placeholder:theme-text-muted theme-input-focus focus:ring-2 theme-input-focus" /></label>
              <label className="block"><span className="mb-1.5 block text-sm font-semibold theme-text-primary">Category</span><input required value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))} placeholder="e.g. Frontend Development" className="h-11 w-full rounded-xl border theme-border px-3 text-sm outline-none transition placeholder:theme-text-muted theme-input-focus focus:ring-2 theme-input-focus" /></label>
              <label className="block"><span className="mb-1.5 block text-sm font-semibold theme-text-primary">Difficulty</span><select required value={form.difficulty} onChange={(event) => setForm((current) => ({ ...current, difficulty: event.target.value }))} className="h-11 w-full rounded-xl border theme-border theme-card-surface px-3 text-sm outline-none transition theme-input-focus focus:ring-2 theme-input-focus">{difficulties.map((difficulty) => <option key={difficulty}>{difficulty}</option>)}</select></label>
              {editingInterview && <label className="block"><span className="mb-1.5 block text-sm font-semibold theme-text-primary">Manual interview status</span><select value={form.status} onChange={(event) => setForm((current) => ({ ...current, status: event.target.value }))} className="h-11 w-full rounded-xl border theme-border theme-card-surface px-3 text-sm outline-none transition theme-input-focus focus:ring-2 theme-input-focus">{statuses.map((status) => <option key={status} value={status}>{displayStatus(status)}</option>)}</select><span className="mt-1.5 block text-xs leading-5 theme-text-muted">Manually managed; practice progress is calculated from mock sessions.</span></label>}
              {formError && <p className="mb-0 rounded-lg border theme-border-error theme-error-surface px-3 py-2.5 text-sm theme-text-error" role="alert">{formError}</p>}
              {formRecovery && <button type="button" onClick={() => loadInterviews()} className="text-sm font-semibold theme-text-accent">Reload interviews</button>}
              <div className="flex flex-col-reverse gap-2 border-t theme-border-subtle pt-4 sm:flex-row sm:justify-end">
                <button type="button" onClick={closeModal} disabled={saving} className="rounded-xl border theme-border px-4 py-2.5 text-sm font-semibold theme-text-secondary transition theme-hover-surface disabled:opacity-50">Cancel</button>
                <button type="submit" disabled={saving} className="inline-flex items-center justify-center gap-2 rounded-xl theme-primary-button px-5 py-2.5 text-sm font-semibold theme-text-primary transition theme-hover-primary disabled:cursor-wait disabled:opacity-60">{saving && <span className="h-4 w-4 animate-spin rounded-full border-2 theme-spinner-border theme-spinner-head" />}{saving ? "Saving…" : editingInterview ? "Save changes" : "Create interview"}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

export default InterviewsPage;
