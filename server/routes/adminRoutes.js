import express from "express";
import {
  getCurrentAdmin, getDashboardStats, listUsers, getUserDetails, listUserInterviews,
  listAdminQuestions, getAdminQuestion,
  listAdminEvaluations, getAdminEvaluation,
  listAdminInterviews, getAdminInterview, listAdminInterviewQuestions, listAdminInterviewAttempts,
  getAdminAIMonitoringSummary, listAdminAIMonitoringOperations, getAdminAIMonitoringOperation,
} from "../controllers/adminController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import requireAdmin from "../middleware/requireAdmin.js";
import { accountStatusResponsePolicy, registerAccountStatusRoutes } from "./accountStatusRoutes.js";

const router = express.Router();

router.use(accountStatusResponsePolicy);
router.use(["/dashboard/stats", "/users", "/interviews", "/questions", "/evaluations", "/ai-monitoring"], (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.use(authMiddleware, requireAdmin);

router.get("/me", getCurrentAdmin);
router.get("/dashboard/stats", getDashboardStats);
router.get("/users", listUsers);
router.get("/users/:userId", getUserDetails);
router.get("/users/:userId/interviews", listUserInterviews);
router.get("/interviews", listAdminInterviews);
router.get("/interviews/:interviewId", getAdminInterview);
router.get("/interviews/:interviewId/questions", listAdminInterviewQuestions);
router.get("/interviews/:interviewId/attempts", listAdminInterviewAttempts);
router.get("/questions", listAdminQuestions);
router.get("/questions/:questionId", getAdminQuestion);
router.get("/evaluations", listAdminEvaluations);
router.get("/evaluations/:resultId", getAdminEvaluation);
router.get("/ai-monitoring/summary", getAdminAIMonitoringSummary);
router.get("/ai-monitoring/operations", listAdminAIMonitoringOperations);
router.get("/ai-monitoring/operations/:operationId", getAdminAIMonitoringOperation);
registerAccountStatusRoutes(router);
router.use("/ai-monitoring", (error, _req, res, next) => {
  if (!(error instanceof URIError) || error.status !== 400) return next(error);
  return res.status(400).json({ success: false, message: "Invalid administrator AI monitoring request." });
});
router.use("/evaluations", (error, _req, res, next) => {
  if (!(error instanceof URIError) || error.status !== 400) return next(error);
  return res.status(400).json({ success: false, message: "Invalid administrator evaluation request." });
});
router.use("/questions", (error, _req, res, next) => {
  if (!(error instanceof URIError) || error.status !== 400) return next(error);
  return res.status(400).json({ success: false, message: "Invalid administrator question request." });
});
router.use("/interviews", (error, _req, res, next) => {
  if (!(error instanceof URIError) || error.status !== 400) return next(error);
  return res.status(400).json({ success: false, message: "Invalid administrator interview request." });
});
router.use("/users", (error, _req, res, next) => {
  if (!(error instanceof URIError) || error.status !== 400) return next(error);
  return res.status(400).json({ success: false, message: "Invalid administrator user request." });
});

export default router;
