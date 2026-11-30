# Administrator Interview Management API

All four endpoints are read-only GET requests protected by current-account authentication and the current database administrator role. Responses carry `Cache-Control: no-store`. A success uses `{ success: true, data }`. Errors use `{ success: false, message }`.

## Listing

`GET /api/admin/interviews` accepts these optional query parameters.

| Parameter | Values and defaults |
|---|---|
| `page`, `limit` | Positive decimal integers, default 1 and 25. Limit is at most 100 and the offset is at most 10,000. |
| `search` | Trimmed literal case-insensitive title substring, up to 100 Unicode code points before trimming. Empty means no filter. |
| `category` | Nonempty trimmed exact category, case-sensitive, up to 100 Unicode code points before trimming. |
| `difficulty` | `Beginner`, `Intermediate`, or `Advanced` |
| `practiceStatus` | `scheduled`, `in-progress`, or `completed` |
| `sortBy`, `sortOrder` | `title`, `createdAt`, or `difficulty`, with `asc` or `desc`. Defaults to `createdAt`, `desc`. |

Unknown or duplicate keys, malformed encodings, control characters, operator-shaped keys, and invalid values return 400. Filters apply before totals and pagination. Sort order uses MongoDB simple collation and the interview ID as a tie-breaker in the same direction. A valid empty or out-of-range page returns 200 with an empty array and the matching total.

`data` contains `interviews` and `pagination`. Each interview has exactly `id`, `title`, `category`, `difficulty`, `practiceStatus`, `createdAt`, `owner`, `questionCount`, and `attemptCount`. Pagination has exactly `page`, `limit`, `totalRecords`, and `totalPages`.

## Detail and child pages

Each `:interviewId` is a 24-digit hexadecimal ObjectId. A missing interview returns 404 after authorization. Malformed IDs and unsupported query parameters return 400. The detail endpoint accepts an empty query. Child endpoints accept only `page` and `limit` with the listing bounds.

| Endpoint | Fields under `data` |
|---|---|
| `/api/admin/interviews/:interviewId` | `interview` with the listing fields except `attemptCount`, `attempts` with `total`, `completed`, `inProgress`, `unknownStatus`, and `evaluations` with `status`, `averageScore`, `scoredAttempts` |
| `/api/admin/interviews/:interviewId/questions` | `questions` with rows containing `id`, `questionText`, `category`, `difficulty`, `order`, `createdAt`, plus `pagination` |
| `/api/admin/interviews/:interviewId/attempts` | `attempts` with rows containing `id`, `status`, `startedAt`, `completedAt`, `durationSeconds`, `totalQuestions`, `evaluationStatus`, `overallScore`, `performanceRating`, plus `pagination` |

Question pages sort valid orders ascending, then unavailable orders, with ID ascending for ties. Attempt pages sort by stored start date descending, falling back to creation date and then sorting ties by ID descending. Durations are in seconds. Valid timestamps are UTC ISO strings. Unavailable fields are null, with `unknown` used for unsupported attempt or evaluation statuses. Genuine numeric zero values remain zero.

## Ownership and statistics

An interview with a scalar ObjectId remains visible if its owner is missing. The owner is null in that case or when the owner reference is malformed. An existing owner snapshot contains exactly `id`, `name`, `email`, and `accountStatus`. Account-state validation defaults genuine legacy absence to active and represents malformed state as `unknown`.

Questions must have a scalar ObjectId link to the existing interview. Attempts must also have a scalar owner ID matching the interview's stored owner. This retains matching historical attempts if the owner document was deleted. A malformed interview owner reference yields zero qualifying attempts. Children of deleted interviews are unavailable through these routes.

Practice status is completed when a qualifying completed attempt exists, otherwise in-progress when a qualifying in-progress attempt exists, and scheduled otherwise. Stored interview status has no effect. An unrecognized attempt status counts toward total attempts and `unknownStatus`.

Evaluation tallies cover completed attempts and include `not-requested`, `pending`, `completed`, `failed`, and `unknown`. Missing or null evaluation status means `not-requested`. A valid score is a numeric value between 0 and 100 on a completed attempt with a completed evaluation. The average uses only those scores and is rounded to one decimal place. With no eligible scores, the average is null and the scored count is zero. An attempt's performance rating is visible only when its score is eligible and the rating is one of the stored schema values.

## Privacy and query limits

The response allowlists exclude expected answers, answer snapshots, prompts, feedback, provider errors, credentials, and account authentication metadata. Authentication and authorization retain their existing 401 and 403 responses. Database failures return a generic 500 or 503.

Listing and detail use one aggregation command each after authentication. Without a practice-status filter, relationship lookups work on the selected page. A practice-status filter derives attempt summaries for candidate interviews before pagination and can cost more. Child pages use a parent lookup and separate bounded count and page reads, so concurrent writes can introduce a transient count discrepancy. Each aggregation has a 3-second server execution budget.

For index review, evaluate `InterviewResult { interview: 1, user: 1 }` and `Question { interview: 1 }` for relationship matching, plus `Interview { createdAt: -1, _id: -1 }` for the default sort. An unanchored literal substring and computed practice status can still require scans. Child sort expressions and MongoDB's aggregation document size limits also apply. Validate candidate indexes against deployment data and workload before provisioning.
