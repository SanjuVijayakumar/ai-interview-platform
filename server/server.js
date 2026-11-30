import express from "express";
import cors from "cors";
import dotenv from "dotenv";

import connectDB from "./config/db.js";
import authRoutes from "./routes/authRoutes.js";
import interviewRoutes from "./routes/interviewRoutes.js";
import questionRoutes from "./routes/questionRoutes.js";
import resultRoutes from "./routes/resultRoutes.js";
import aiQuestionRoutes from "./routes/aiQuestionRoutes.js";
import mockSessionRoutes from "./routes/mockSessionRoutes.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";


dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors({ origin: "http://localhost:5173", }));
// Account-management requests use their own JSON parser after administrator authorization.
app.use("/api/admin", adminRoutes);
app.use(express.json());

// Root route
app.get("/", (req, res) => {
    res.json({
    message: "AI Interview Preparation Platform API is running!",
    });
});

// Health-check API
app.get("/api/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Backend server is running",
  });
});

// Register API routes
app.use("/api/auth", authRoutes);

app.use("/api/admin", (req, res) => {
  res.status(404).json({
    success: false,
    message: "Admin endpoint not found",
  });
});

app.use("/api/interviews", interviewRoutes);
app.use("/api/interviews", aiQuestionRoutes);
app.use("/api/questions", questionRoutes);
app.use("/api/results", resultRoutes);
app.use("/api", mockSessionRoutes);
app.use("/api/dashboard", dashboardRoutes);

// Start server after connctng  to MongoDB
const startServer = async () => {
  try {
    await connectDB();
    app.listen(PORT, () => {
      console.log(`Server running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error.message);
    process.exit(1);
  }
};

startServer();
