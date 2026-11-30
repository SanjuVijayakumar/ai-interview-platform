# Administrator Evaluation Management API

Both endpoints are read-only GET requests. The bearer token must identify an active account with a current database role of `admin`. Every response carries `Cache-Control: no-store`. Success uses `{ success: true, data }`. Errors use `{ success: false, message }` with 400 for invalid requests, 401 for failed authentication, 403 for authorization denial, 404 for missing or ineligible details, and generic 500 or 503 responses for database failures.

## Listing

`GET /api/admin/evaluations` accepts the following optional query parameters.

| Parameter | Accepted values |
|---|---|
| `page`, `limit` | Positive decimal integers. Defaults are 1 and 25. Limit is at most 100, and `(page - 1) * limit` is at most 10,000. |
| `search` | Literal case-insensitive substring of the resolved interview title. Up to 100 Unicode code points before trimming. An empty value applies no filter. |
| `evaluationStatus` | `not-requested`, `pending`, `completed`, `failed`, or `unknown`. |
| `performanceRating` | `excellent`, `strong`, `developing`, or `needs-practice`. |
| `minScore`, `maxScore` | Inclusive decimal bounds from 0 through 100. One to three integer digits and optional fractional digits. Signs and exponent notation are rejected. The minimum cannot exceed the maximum. MongoDB compares the normalized numeric score and bounds as doubles. |
| `interviewId`, `userId` | Case-insensitive 24-digit hexadecimal ObjectIds. Filters require the corresponding association to resolve. |
| `sortBy` | `completedAt` (default), `evaluationCompletedAt`, `overallScore`, or `evaluationAttemptCount`. |
| `sortOrder` | `asc` or `desc` (default). Nulls come first ascending and last descending. Result ID breaks ties in the selected direction. |

Unknown or duplicate keys, operator-shaped keys, malformed encoding, control characters, invalid values, and query strings over 4,096 characters return 400. Filters combine with AND and apply before totals and pagination. A valid out-of-range page returns an empty array with the matching total.

The success payload is `{ success: true, data: { evaluations, pagination } }`. Pagination contains exactly `page`, `limit`, `totalRecords`, and `totalPages` as integers. `totalPages` is zero for zero matches.

Each entry in `evaluations` contains exactly these fields.

| Response field | Definition |
|---|---|
| `id` | Lowercase hexadecimal `InterviewResult._id`. |
| `interview` | Null or `{ id, title, category, difficulty }`. `id` is the resolved interview ID. Blank or malformed title and category are null. Difficulty is `Beginner`, `Intermediate`, `Advanced`, or null. |
| `owner` | Null or `{ id, name, email, accountStatus }`. `id` is the resolved result owner ID. Blank or malformed name and invalid email are null. Account status is `active`, `suspended`, or `unknown` under the shared account-state validator. |
| `completedAt` | Persisted interview attempt completion timestamp or null. |
| `evaluationStatus` | Stored supported status. Missing or null means `not-requested`, and other malformed or unsupported values map to `unknown`. |
| `overallScore` | Persisted BSON numeric score within 0–100 on a completed evaluation, otherwise null. Zero is valid. |
| `performanceRating` | A supported stored rating on an eligible scored evaluation, otherwise null. |
| `evaluationAttemptCount` | Persisted nonnegative safe integer or null. A stored zero remains zero. |
| `evaluationRequestedAt`, `evaluationCompletedAt` | Persisted lifecycle timestamps or null. |
| `evaluationModel` | Persisted nonblank model string or null. |
| `evaluationErrorCode` | Null unless status is `failed` and the stored code is in the safe list below. |

Failure codes are `configuration`, `invalid_request`, `rate_limited`, `quota_exhausted`, `timeout`, `refused`, `incomplete_output`, `invalid_output`, `provider_unavailable`, `invalid_input`, `input_too_large`, `evaluation_interrupted`, and `evaluation_failed`.

## Details

`GET /api/admin/evaluations/:resultId` accepts a 24-digit hexadecimal result ID and an empty query. The success payload is `{ success: true, data: { evaluation } }`. The evaluation includes all listing fields and exactly these additional fields.

| Response field | Definition |
|---|---|
| `status` | `completed`. |
| `startedAt` | Persisted interview attempt start timestamp or null. |
| `durationSeconds` | Persisted finite nonnegative duration in seconds or null. |
| `totalQuestions` | Persisted nonnegative safe integer or null. |
| `answeredCount`, `unansweredCount` | Both are persisted nonnegative safe integers on a completed evaluation when they sum to the persisted `totalQuestions`. Otherwise both are null. |
| `evaluationStartedAt`, `evaluationFailedAt` | Persisted lifecycle timestamps or null. |
| `evaluationPromptVersion`, `rubricVersion` | Persisted nonblank version strings or null. |
| `rubricWeights` | A nonempty map of supported dimensions to positive fractions that sum to 1 within 0.00000001, or null. Supported dimensions are `technicalAccuracy`, `relevance`, `completeness`, and `clarity`. |

Timestamps use UTC ISO strings. Missing or malformed values use null. The schema persists the model but has no reliable provider identifier.

## Eligibility, ownership, and privacy

Both reads include attempts with a BSON ObjectId result ID and the stored scalar string session status `completed`. Evaluation status, score, and association availability do not determine attempt eligibility. Ineligible or absent detail keys return 404. Eligibility and score rules follow Administrator Evaluation Statistics. Ratings use the persisted values, including null on all-blank evaluations.

Both result references must be scalar ObjectIds. An existing interview resolves only when its stored owner is a scalar ObjectId equal to the result owner. Conflicting or malformed references suppress both associations while preserving the attempt. If the interview document was deleted, the interview is null and the scalar result owner can still resolve. If the owner was deleted, the owner is null and an interview matching the stored owner ID can still resolve. Historical metadata stays null where absent. No values are derived from private answers.

Database projections and response allowlists exclude answers, expected or reference answers, snapshots, personal feedback, raw prompts and provider data, credentials, lease data, and audit records. Owner account-state fields are projected solely for validation, and only the derived status is returned. The endpoints do not request evaluations, retry a failure, recover a claim, recalculate scores, write records, or call a provider.

## Query execution

Each endpoint uses one aggregation after the existing authentication read, with a 3-second server execution budget. Listing uses a facet for exact totals and the selected page. The unfiltered listing joins metadata only for the selected page. Interview-title and ID filters need pre-pagination association checks, and lookups use the related collections' `_id` indexes.

Totals and page selection use the same candidate stream within a request. Related documents can change while the query runs, and separate page or detail requests can see intervening writes. Offset pagination can therefore repeat or omit a row when records change between requests.

Standalone synthetic verification used 1,013 result documents. Default and title/score-filtered plans examined all 1,013 results. The combined title and score filter examined 501 interview documents via `_id_`. A hinted disposable `{ status: 1, interview: 1 }` index reduced result documents examined for the interview-ID query from 1,013 to 509. For an owner-heavy workload, evaluate `{ status: 1, user: 1 }` separately. A `status` index may have low selectivity. Exact counts, computed sort keys and status buckets, and the unanchored title substring still require work across candidate records. The computed sorts cannot use a raw date or score index to supply their ordering. Confirm query plans and latency at representative data volumes before provisioning indexes.
