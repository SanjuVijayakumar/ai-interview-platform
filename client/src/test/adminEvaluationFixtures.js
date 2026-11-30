import { attempt, date, interview } from "./adminInterviewFixtures.js";

export const evaluation = {
  id: attempt.id, interview: { id: interview.id, title: interview.title, category: interview.category, difficulty: interview.difficulty },
  owner: interview.owner, completedAt: date, evaluationStatus: "completed", overallScore: 0, performanceRating: "needs-practice",
  evaluationAttemptCount: 0, evaluationRequestedAt: date, evaluationCompletedAt: date, evaluationModel: "stored-model", evaluationErrorCode: null,
};
export const evaluationDetail = {
  ...evaluation, status: "completed", startedAt: date, durationSeconds: 0, totalQuestions: 2, answeredCount: 0, unansweredCount: 2,
  evaluationStartedAt: date, evaluationFailedAt: null, evaluationPromptVersion: "1.1", rubricVersion: "1.0",
  rubricWeights: { relevance: 0.3, completeness: 0.35, clarity: 0.35 },
};
export const legacyEvaluation = {
  ...evaluation, id: "f".repeat(24), interview: null, owner: null, evaluationStatus: "failed", overallScore: null,
  performanceRating: null, evaluationAttemptCount: null, evaluationRequestedAt: null, evaluationCompletedAt: null,
  evaluationModel: null, evaluationErrorCode: "timeout",
};
