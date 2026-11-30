import { useCallback, useState } from "react";
import { Link, useLocation, useOutletContext, useParams } from "react-router-dom";
import { AdminAccountStatusBadge, AdminDate, AdminDetailField } from "../components/admin/AdminUserFields.jsx";
import { AdminInterviewRequestStatus } from "../components/admin/AdminInterviewFields.jsx";
import { adminButton, adminCard, formatAdminNumber } from "../components/admin/adminInterviewPresentation.js";
import { useAdminRead } from "../components/admin/useAdminRead.js";
import { isAdminInterviewId } from "../services/adminInterviewsService.js";
import { getAdminQuestionDetails } from "../services/adminQuestionsService.js";
import { ADMIN_INTERVIEWS_PATH } from "./adminInterviewNavigation.js";
import { ADMIN_QUESTIONS_PATH, restoreQuestionQuery } from "./adminQuestionNavigation.js";
import { ADMIN_USERS_PATH } from "./adminUserNavigation.js";

function QuestionAssociations({ interview, owner }) {
  return <div className="grid gap-4 lg:grid-cols-2">
    <section className={adminCard + " space-y-3 p-5"} aria-labelledby="question-interview-heading">
      <h3 id="question-interview-heading" className="font-semibold">Interview information</h3>
      {interview ? <>
        <dl className="grid gap-3 sm:grid-cols-2">
          <AdminDetailField label="Title">{interview.title ?? "Title unavailable"}</AdminDetailField>
          <AdminDetailField label="Category">{interview.category ?? "Unavailable"}</AdminDetailField>
          <AdminDetailField label="Difficulty">{interview.difficulty ?? "Unavailable"}</AdminDetailField>
          <AdminDetailField label="Creation date"><AdminDate value={interview.createdAt} /></AdminDetailField>
        </dl>
        <Link className={adminButton} to={ADMIN_INTERVIEWS_PATH + "/" + interview.id}>View Interview Details</Link>
      </> : <p className="theme-text-secondary text-sm">Interview unavailable</p>}
    </section>
    <section className={adminCard + " space-y-3 p-5"} aria-labelledby="question-owner-heading">
      <h3 id="question-owner-heading" className="font-semibold">Owner information</h3>
      {owner ? <>
        <dl className="grid gap-3 sm:grid-cols-2">
          <AdminDetailField label="Name">{owner.name ?? "Name unavailable"}</AdminDetailField>
          <AdminDetailField label="Email">{owner.email ?? "Email unavailable"}</AdminDetailField>
          <AdminDetailField label="Account status"><AdminAccountStatusBadge status={owner.accountStatus} /></AdminDetailField>
        </dl>
        <Link className={adminButton} to={ADMIN_USERS_PATH + "/" + owner.id}>View Owner Details</Link>
      </> : <p className="theme-text-secondary text-sm">Owner unavailable</p>}
    </section>
  </div>;
}

function QuestionMessage({ title, children }) {
  return <section className={adminCard + " space-y-2 p-5"}>
    <h2 className="text-xl font-bold">{title}</h2>
    <p role="alert" className="theme-text-secondary text-sm">{children}</p>
  </section>;
}

function QuestionDetails({ questionId, capability }) {
  const [missing, setMissing] = useState(false);
  const onMissing = useCallback(() => setMissing(true), []);
  const read = useCallback((signal) => getAdminQuestionDetails(questionId, { capability, signal }), [questionId, capability]);
  const request = useAdminRead(read, capability, { enabled: !missing, onMissing });
  if (!capability.isCurrent()) return null;
  if (missing) return <QuestionMessage title="Question Not Found">This question is no longer available.</QuestionMessage>;

  const row = request.data?.question;
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-bold">Question Overview</h2>
      <button type="button" className={adminButton} onClick={request.load} disabled={request.loading}>Refresh question</button>
    </div>
    <AdminInterviewRequestStatus label="question details" {...request} />
    {row && <>
      <section className={adminCard + " min-w-0 space-y-4 p-5"} aria-labelledby="question-text-heading">
        <h3 id="question-text-heading" className="font-semibold">Question text</h3>
        <p className="wrap-anywhere whitespace-pre-wrap">{row.questionText ?? "Question text unavailable"}</p>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <AdminDetailField label="Category">{row.category ?? "Unavailable"}</AdminDetailField>
          <AdminDetailField label="Difficulty">{row.difficulty ?? "Unavailable"}</AdminDetailField>
          <AdminDetailField label="Order">{formatAdminNumber(row.order)}</AdminDetailField>
          <AdminDetailField label="Creation date"><AdminDate value={row.createdAt} /></AdminDetailField>
        </dl>
      </section>
      <QuestionAssociations interview={row.interview} owner={row.owner} />
    </>}
  </>;
}

export default function AdminQuestionDetailsPage() {
  const { questionId } = useParams();
  const { state, key } = useLocation();
  const { capability, questionReturn } = useOutletContext();
  const returnKey = state?.questionReturnKey;
  const listingState = restoreQuestionQuery(questionReturn, returnKey, capability) ? { questionReturnKey: returnKey } : null;
  return <div className="min-w-0 space-y-6 theme-text-primary">
    <Link className={adminButton} to={ADMIN_QUESTIONS_PATH} state={listingState}>Back to Questions</Link>
    {isAdminInterviewId(questionId)
      ? <QuestionDetails key={key + ":" + questionId} questionId={questionId} capability={capability} />
      : <QuestionMessage title="Invalid Question ID">Choose a question from Question Management.</QuestionMessage>}
  </div>;
}
