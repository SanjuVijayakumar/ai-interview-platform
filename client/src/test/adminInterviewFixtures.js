export const interviewId = "c".repeat(24);
export const otherInterviewId = "d".repeat(24);
export const ownerId = "e".repeat(24);
export const date = "2026-01-02T00:00:00.000Z";
export const interview = {
  id: interviewId, title: "Systems [QA]", category: "Technical", difficulty: "Advanced",
  practiceStatus: "completed", createdAt: date, questionCount: 2,
  owner: { id: ownerId, name: "Ada Lovelace", email: "ada@example.test", accountStatus: "suspended" },
};
export const detail = {
  interview,
  attempts: { total: 3, completed: 1, inProgress: 1, unknownStatus: 1 },
  evaluations: { status: { "not-requested": 0, pending: 0, completed: 1, failed: 0, unknown: 0 }, averageScore: 0, scoredAttempts: 1 },
};
export const question = {
  id: "1".repeat(24), questionText: "How would you design the queue?", category: "Technical",
  difficulty: "Advanced", order: 1, createdAt: date,
};
export const attempt = {
  id: "2".repeat(24), status: "completed", startedAt: date, completedAt: date, durationSeconds: 3661,
  totalQuestions: 2, evaluationStatus: "completed", overallScore: 0, performanceRating: "needs-practice",
};
export const page = (key, rows, { page = 1, limit = 25, totalRecords = rows.length } = {}) => ({
  [key]: rows, pagination: { page, limit, totalRecords, totalPages: Math.ceil(totalRecords / limit) },
});
export const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
export const success = (data) => json({ success: true, data });
