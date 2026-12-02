import express from "express";
import cors from "cors";
import authRoutes from "./routes/authRoutes.js";
import interviewRoutes from "./routes/interviewRoutes.js";
import questionRoutes from "./routes/questionRoutes.js";
import resultRoutes from "./routes/resultRoutes.js";
import { createAIQuestionRoutes } from "./routes/aiQuestionRoutes.js";
import { createMockSessionRoutes } from "./routes/mockSessionRoutes.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";

export function createApp({ recorder, providerFactory } = {}) {
  const app = express();
  const aiOptions = { recorder, providerFactory };
  app.use(cors({ origin: "http://localhost:5173" }));
  // Account-management requests use their own JSON parser after administrator authorization.
  app.use("/api/admin", adminRoutes);
  app.use(express.json());

  app.get("/", (_req, res) => res.json({ message: "AI Interview Preparation Platform API is running!" }));
  app.get("/api/health", (_req, res) => res.json({ success: true, message: "Backend server is running" }));

  app.use("/api/auth", authRoutes);
  app.use("/api/admin", (_req, res) => res.status(404).json({ success: false, message: "Admin endpoint not found" }));
  app.use("/api/interviews", interviewRoutes);
  app.use("/api/interviews", createAIQuestionRoutes(aiOptions));
  app.use("/api/questions", questionRoutes);
  app.use("/api/results", resultRoutes);
  app.use("/api", createMockSessionRoutes(aiOptions));
  app.use("/api/dashboard", dashboardRoutes);
  return app;
}
