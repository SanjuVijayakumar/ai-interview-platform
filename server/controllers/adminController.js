import mongoose from "mongoose";
import { getAdminQuestions, getAdminQuestionDetails, parseAdminQuestionsQuery } from "../services/adminQuestionsService.js";
import { getAdminDashboardStats } from "../services/adminDashboardStatsService.js";
import { getAdminEvaluations, getAdminEvaluationDetails, parseAdminEvaluationsQuery } from "../services/adminEvaluationsService.js";
import { getAdminUsers, parseAdminUsersQuery } from "../services/adminUsersService.js";
import {
  getAdminUserDetails, getAdminUserInterviews, parseAdminUserHistoryQuery,
} from "../services/adminUserDetailsService.js";
import {
  getAdminInterviewAttempts, getAdminInterviewDetails, getAdminInterviewQuestions, getAdminInterviews,
  parseAdminInterviewChildQuery, parseAdminInterviewsQuery,
} from "../services/adminInterviewsService.js";
import {
  getAIMonitoringDetails, getAIMonitoringHistory, getAIMonitoringSummary, isAIMonitoringId, parseAIMonitoringQuery,
} from "../services/adminAIMonitoringService.js";

export const getCurrentAdmin = (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      userId: req.user.userId,
      role: req.user.role,
    },
  });
};

const TEMPORARY_DATABASE_ERRORS = new Set([
  "MongooseServerSelectionError",
  "MongoServerSelectionError",
  "MongoNetworkError",
  "MongoNetworkTimeoutError",
  "MongoOperationTimeoutError",
  "MongoNotConnectedError",
  "MongoTopologyClosedError",
  "MongoPoolClearedError",
  "MongoWaitQueueTimeoutError",
]);
const TEMPORARY_DATABASE_CODES = new Set([
  6, 7, 50, 89, 91, 189, 262, 10107, 11600, 11602, 13435, 13436,
  "ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH",
  "ENETUNREACH", "ENOTFOUND", "ETIMEDOUT",
]);

function isTemporaryDatabaseFailure(error) {
  const seen = new Set();
  for (let current = error; current && typeof current === "object" && !seen.has(current); current = current.cause) {
    seen.add(current);
    if (
      TEMPORARY_DATABASE_ERRORS.has(current.name) ||
      TEMPORARY_DATABASE_CODES.has(current.code) ||
      (current.name === "MongooseError" && /buffering timed out/i.test(current.message))
    ) return true;
  }
  return false;
}


export const getDashboardStats = async (_req, res) => {
  try {
    const data = await getAdminDashboardStats();
    return res.status(200).json({ success: true, data });
  } catch (error) {
    const unavailable = isTemporaryDatabaseFailure(error);
    console.error("Administrator dashboard statistics failed.", {
      category: unavailable ? "database_unavailable" : "query_error",
    });
    return res.status(unavailable ? 503 : 500).json({
      success: false,
      message: "Failed to retrieve administrator dashboard statistics.",
    });
  }
};

export const listUsers = async (req, res) => {
  const queryStart = req.originalUrl.indexOf("?");
  const rawQuery = queryStart === -1 ? "" : req.originalUrl.slice(queryStart + 1);
  const options = parseAdminUsersQuery(rawQuery);
  if (!options) {
    return res.status(400).json({
      success: false,
      message: "Invalid administrator user listing query parameters.",
    });
  }

  try {
    const data = await getAdminUsers(options);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    const unavailable = isTemporaryDatabaseFailure(error);
    console.error("Administrator user listing failed.", {
      category: unavailable ? "database_unavailable" : "query_error",
    });
    return res.status(unavailable ? 503 : 500).json({
      success: false,
      message: "Failed to retrieve administrator users.",
    });
  }
};

function userDetailsEndpoint(read, parseQuery, failureMessage) {
  return async (req, res) => {
    const { userId } = req.params;
    const queryStart = req.originalUrl.indexOf("?");
    const rawQuery = queryStart === -1 ? "" : req.originalUrl.slice(queryStart + 1);
    const options = parseQuery(rawQuery);
    if (!/^[0-9a-f]{24}$/i.test(userId) || !options) {
      return res.status(400).json({ success: false, message: "Invalid administrator user request." });
    }

    try {
      const data = await read(new mongoose.Types.ObjectId(userId), options);
      if (!data) return res.status(404).json({ success: false, message: "User not found." });
      return res.status(200).json({ success: true, data });
    } catch (error) {
      const unavailable = isTemporaryDatabaseFailure(error);
      console.error("Administrator user details read failed.", {
        category: unavailable ? "database_unavailable" : "query_error",
      });
      return res.status(unavailable ? 503 : 500).json({ success: false, message: failureMessage });
    }
  };
}

export const getUserDetails = userDetailsEndpoint(
  getAdminUserDetails,
  (rawQuery) => rawQuery === "" ? {} : null,
  "Failed to retrieve administrator user details.",
);

export const listUserInterviews = userDetailsEndpoint(
  getAdminUserInterviews,
  parseAdminUserHistoryQuery,
  "Failed to retrieve administrator user interview history.",
);

function adminReadEndpoint(read, parseQuery, {
  detail = true, resource = "interview", idParam = resource + "Id",
  validId = (value) => /^[0-9a-f]{24}$/i.test(value), toId = (value) => new mongoose.Types.ObjectId(value),
} = {}) {
  return async (req, res) => {
    const targetId = req.params[idParam];
    const queryStart = req.originalUrl.indexOf("?");
    const query = parseQuery(queryStart === -1 ? "" : req.originalUrl.slice(queryStart + 1));
    if (!query || (detail && !validId(targetId))) {
      return res.status(400).json({ success: false, message: "Invalid administrator " + resource + " request." });
    }
    try {
      const data = detail ? await read(toId(targetId), query) : await read(query);
      if (!data) return res.status(404).json({ success: false, message: resource[0].toUpperCase() + resource.slice(1) + " not found." });
      return res.status(200).json({ success: true, data });
    } catch (error) {
      const unavailable = isTemporaryDatabaseFailure(error);
      console.error("Administrator " + resource + " read failed.", {
        category: unavailable ? "database_unavailable" : "query_error",
      });
      return res.status(unavailable ? 503 : 500).json({
        success: false, message: "Failed to retrieve administrator " + resource + " data.",
      });
    }
  };
}

export const listAdminInterviews = adminReadEndpoint(getAdminInterviews, parseAdminInterviewsQuery, { detail: false });
export const getAdminInterview = adminReadEndpoint(getAdminInterviewDetails, (query) => query === "" ? {} : null);
export const listAdminInterviewQuestions = adminReadEndpoint(getAdminInterviewQuestions, parseAdminInterviewChildQuery);
export const listAdminInterviewAttempts = adminReadEndpoint(getAdminInterviewAttempts, parseAdminInterviewChildQuery);
export const listAdminQuestions = adminReadEndpoint(getAdminQuestions, parseAdminQuestionsQuery, { detail: false, resource: "question" });
export const getAdminQuestion = adminReadEndpoint(getAdminQuestionDetails, (query) => query === "" ? {} : null, { resource: "question" });
export const listAdminEvaluations = adminReadEndpoint(getAdminEvaluations, parseAdminEvaluationsQuery, { detail: false, resource: "evaluation" });
export const getAdminEvaluation = adminReadEndpoint(getAdminEvaluationDetails, (query) => query === "" ? {} : null,
  { resource: "evaluation", idParam: "resultId" });

export const getAdminAIMonitoringSummary = adminReadEndpoint(getAIMonitoringSummary, (query) => parseAIMonitoringQuery(query, "summary"),
  { detail: false, resource: "AI monitoring" });
export const listAdminAIMonitoringOperations = adminReadEndpoint(getAIMonitoringHistory, (query) => parseAIMonitoringQuery(query, "history"),
  { detail: false, resource: "AI monitoring" });
export const getAdminAIMonitoringOperation = adminReadEndpoint(getAIMonitoringDetails, (query) => parseAIMonitoringQuery(query, "detail"),
  { resource: "AI monitoring operation", idParam: "operationId", validId: isAIMonitoringId, toId: (value) => value });
