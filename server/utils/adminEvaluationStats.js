export const EVALUATION_STATUSES = ["not-requested", "pending", "completed", "failed", "unknown"];
export const evaluationStatusExpression = { $ifNull: ["$evaluationStatus", "not-requested"] };
export const completedAttemptExpression = { $eq: ["$status", "completed"] };
export const eligibleScoreExpression = { $and: [
  completedAttemptExpression, { $eq: [evaluationStatusExpression, "completed"] },
  { $isNumber: "$overallScore" },
  { $gte: ["$overallScore", 0] }, { $lte: ["$overallScore", 100] },
] };

export const countIf = (condition) => ({ $sum: { $cond: [condition, 1, 0] } });

export function evaluationCountFields(completed = completedAttemptExpression, status = evaluationStatusExpression) {
  return Object.fromEntries(EVALUATION_STATUSES.map((key) => {
    const matches = key === "unknown"
      ? { $not: [{ $in: [status, EVALUATION_STATUSES.slice(0, -1)] }] }
      : { $eq: [status, key] };
    return [`evaluation_${key}`, countIf({ $and: [completed, matches] })];
  }));
}

export function averageEvaluationScore(scoreSum, scoredAttempts) {
  return scoredAttempts ? Math.round((scoreSum / scoredAttempts) * 10) / 10 : null;
}
