# Candidate interview and result pagination

Authenticated `GET /api/interviews` and `GET /api/results` always return a bounded page of records owned by the caller. A request with no query parameters returns page 1 with up to 25 records.

| Parameter | Endpoints | Behavior |
| --- | --- | --- |
| `page` | Both | Positive integer. Defaults to 1. |
| `limit` | Both | Positive integer. Defaults to 25 and accepts up to 100. |
| `search` | Interviews | Case-insensitive literal title substring. Up to 100 characters before trimming. An empty term applies no title filter. |
| `difficulty` | Interviews | Exact match for `Beginner`, `Intermediate`, or `Advanced`. |

The maximum offset is 10,000, calculated as `(page - 1) * limit`. Invalid values and duplicate, malformed, or unsupported parameters return HTTP 400. Both endpoints sort by `createdAt` descending, then by `_id` descending.

Interview responses contain `success`, `count`, `interviews`, `totalInterviews`, and `pagination`. `totalInterviews` counts all owned interviews before applying search or difficulty. Returned interview records include derived `practiceStatus`.

Result responses contain `success`, `count`, `results`, and `pagination`. Result records retain populated interview metadata where available and public answers. Private evaluation internals are excluded.

On both endpoints, `count` is the number of rows on the current page. `pagination` contains `page`, `limit`, `totalRecords` (all matching owned records), and `totalPages`. A valid page past the end returns an empty array and `count: 0`. An empty match set has `totalPages: 0`.

## Traversal and migration

Keep the limit and filters fixed while incrementing `page`, for example from `/api/interviews?page=1&limit=25&difficulty=Advanced` to `/api/interviews?page=2&limit=25&difficulty=Advanced`. Stop at `pagination.totalPages` or when the next page would exceed the offset cap. Offset paging has no cross-request snapshot, so concurrent inserts, edits, or deletions can shift records between pages or temporarily make counts and rows differ.

Older clients that expected the full history in one request must traverse pages and use the appropriate total field. Reading only the first response can omit records and undercount the account.
