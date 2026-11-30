# Administrator Question Management API

Both endpoints are read-only GET requests. Authentication uses current account state and the database administrator role. All responses use `Cache-Control: no-store`. Successful responses use `{ success: true, data }`. Errors use `{ success: false, message }`. Missing or invalid authentication returns 401, an authenticated non-administrator receives 403, and database failures return a generic 500 or 503.

## Listing

`GET /api/admin/questions` accepts these optional parameters.

| Parameter | Values and defaults |
|---|---|
| `page`, `limit` | Positive decimal integers, default 1 and 25. The limit is at most 100 and `(page - 1) * limit` is at most 10,000. |
| `search` | Literal case-insensitive substring of scalar question text, trimmed and limited to 100 Unicode code points before trimming. Empty means no filter. |
| `category` | Nonempty trimmed exact category, case-sensitive, up to 100 Unicode code points before trimming. |
| `difficulty` | `Beginner`, `Intermediate`, or `Advanced`. |
| `interviewId` | A 24-digit hexadecimal ObjectId. Matches the stored scalar ObjectId reference, including references to a deleted interview. |
| `sortBy`, `sortOrder` | `questionText`, `createdAt`, or `difficulty`, with `asc` or `desc`. Defaults to `createdAt`, `desc`. |

Filters combine with AND and apply before counting and pagination. Sort uses MongoDB simple collation and the stored field value, with the question ID as a tie-breaker in the same direction. Difficulty follows lexical order. Unknown or duplicate keys, malformed encodings, control characters, operator-shaped keys, unsupported values, and excessive offsets return 400.

`data` is exactly `{ questions, pagination }`. Pagination is exactly `{ page, limit, totalRecords, totalPages }`, with `totalPages = ceil(totalRecords / limit)`. Empty or out-of-range pages return 200 with an empty array and the matching total.

## Details and row format

`GET /api/admin/questions/:questionId` accepts an empty query and a 24-digit hexadecimal ObjectId. Invalid input returns 400. A missing question returns 404 after authorization. `data` is exactly `{ question }`. Listing and detail rows share these fields.

| Field | Value |
|---|---|
| `id` | Lowercase 24-digit hexadecimal question ID. |
| `questionText`, `category` | Nonblank strings or null. |
| `difficulty` | An allowed difficulty or null. |
| `order` | A finite nonnegative number or null. A legacy numeric zero remains zero. |
| `createdAt` | Valid UTC ISO timestamp or null. |
| `interview` | Null or exactly `{ id, title, category, difficulty, createdAt }`. The ID is a lowercase ObjectId, text fields are nonblank strings or null, and difficulty and timestamp follow the question field rules. |
| `owner` | Null or exactly `{ id, name, email, accountStatus }`. The ID is a lowercase ObjectId, name is a nonblank string or null, email is a valid basic email string or null, and account status is `active`, `suspended`, or `unknown`. |

Questions with a scalar ObjectId ID appear globally even if the interview is missing or the reference is malformed. Owner resolution follows the existing interview's scalar ObjectId user reference. Missing or malformed references produce null associations. A question with no resolved interview always has a null owner. Account-state validation treats genuine legacy absence as active and maps malformed state to unknown. Records with non-ObjectId question IDs are outside the API.

Generated previews and manually entered questions use the same persistence fields. The stored schema supplies no reliable source, provider, or model metadata, so those fields are omitted. The allowlists also exclude expected answers, user answers, snapshots, feedback, prompts, provider payloads, credentials, authentication metadata, and audit records.

## Query execution and index candidates

Listing and details each use one aggregation following authentication, with a 3-second MongoDB execution budget. The listing facets the matching count and page of IDs, then retrieves projected payloads and resolves associations for that page. Keeping full question text outside the facet prevents the page from collecting large question texts into a single BSON document. Indexed equality joins use the collections' existing `_id` indexes.

Totals and page ID selection use the same candidate stream. An intervening delete before payload lookup can shorten the returned page. Separate page and detail requests can also see intervening writes.

For workload review, evaluate `Question { createdAt: -1, _id: -1 }` for the default sort and `Question { interview: 1, createdAt: -1, _id: -1 }` for interview-scoped default listings. Frequently used category and difficulty filters may benefit from matching leading index fields paired with the date and ID sort. An unanchored case-insensitive substring can still require scanning candidates, and exact totals must account for every match.

On a standalone synthetic collection with 1,210 rows, the default unfiltered plan examined 1,210 documents without a candidate sort index and 1,210 keys with the candidate selected. This verifies plan shape on synthetic data. No live indexes were modified.
