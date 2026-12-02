import express from "express";
import authMiddleware from "../middleware/authMiddleware.js";
import { createGenerateQuestions } from "../controllers/aiQuestionController.js";

export function createAIQuestionRoutes(options) {
  const router = express.Router();
  router.post("/:interviewId/generate-questions", authMiddleware, createGenerateQuestions(options));
  return router;
}

export default createAIQuestionRoutes();
