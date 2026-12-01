import { matchPath, Outlet, useLocation } from "react-router-dom";
import AdminNavbar from "../components/admin/AdminNavbar.jsx";
import AdminSidebar from "../components/admin/AdminSidebar.jsx";
import { useState } from "react";

export default function AdminLayout({ capability, groups }) {
  const { pathname } = useLocation();
  // A serializable identity for return navigation within this mounted authorization.
  const [listingScope] = useState(() => Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"));
  const [interviewReturn, setInterviewReturn] = useState(null);
  const [questionReturn, setQuestionReturn] = useState(null);
  const [evaluationReturn, setEvaluationReturn] = useState(null);
  const [monitoringReturn, setMonitoringReturn] = useState(null);
  const page = groups.flatMap(({ pages }) => pages).find(({ path }) => matchPath(`/admin/${path}`, pathname));
  const viewingUserDetails = Boolean(matchPath("/admin/users/:userId", pathname));
  const viewingInterviewDetails = Boolean(matchPath("/admin/interviews/:interviewId", pathname));
  const viewingQuestionDetails = Boolean(matchPath("/admin/questions/:questionId", pathname));
  const viewingEvaluationDetails = Boolean(matchPath("/admin/evaluations/:resultId", pathname));
  const viewingOperationHistory = Boolean(matchPath("/admin/ai-monitoring/operations", pathname));
  const viewingOperationDetails = Boolean(matchPath("/admin/ai-monitoring/operations/:operationId", pathname));
  const title = viewingUserDetails ? "User Details"
    : viewingInterviewDetails ? "Interview Details"
      : viewingQuestionDetails ? "Question Details"
        : viewingEvaluationDetails ? "Evaluation Details"
          : viewingOperationHistory ? "Operation History"
            : viewingOperationDetails ? "Operation Details"
              : page?.title ?? (matchPath("/admin", pathname) ? "Dashboard" : "Page unavailable");

  return (
    <div className="theme-app-shell min-h-screen font-sans lg:flex">
      <AdminSidebar groups={groups} viewingUserDetails={viewingUserDetails} viewingInterviewDetails={viewingInterviewDetails}
        viewingQuestionDetails={viewingQuestionDetails} viewingEvaluationDetails={viewingEvaluationDetails}
        viewingMonitoringOperations={viewingOperationHistory || viewingOperationDetails} />
      <div className="min-w-0 flex-1">
        <AdminNavbar title={title} />
        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-10">
          <Outlet context={{ capability, listingScope, interviewReturn, setInterviewReturn, questionReturn, setQuestionReturn,
            evaluationReturn, setEvaluationReturn, monitoringReturn, setMonitoringReturn }} />
        </main>
      </div>
    </div>
  );
}
