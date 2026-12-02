# Administrator AI monitoring API

All routes require a valid bearer session and a currently active administrator. Existing account and role checks run before telemetry access. Responses use `Cache-Control: no-store` and the existing `{success: true, data}` or `{success: false, message}` envelopes.

| GET route | Query parameters | Success data |
|---|---|---|
| `/api/admin/ai-monitoring/summary` | `from`, `to`, `operationType`, `provider` | `window`, `coverage`, `operations`, `duration`, `invocations`, `usage`, `byOperationType`, `byProvider`, `operationErrors`, `providerErrors` |
| `/api/admin/ai-monitoring/operations` | Summary parameters plus `outcome`, `terminalStage`, `errorCategory`, `page`, `limit` | `window`, `coverage`, `operations`, `pagination` |
| `/api/admin/ai-monitoring/operations/:operationId` | None | `operation`, including the bounded invocation array |

Invalid parameters return 400, missing or invalid authentication returns 401, and denied administrator access returns 403. Missing or expired details return 404. An unprovisioned collection, unavailable database, or timeout returns a safe 503. Other query failures return a safe 500. A provisioned collection with no matching history returns 200 with empty metrics or an empty page. Reads issue no provisioning, index, or mutation commands.

## Time windows, filters, and coverage

Supply both `from` and `to` in canonical UTC format `YYYY-MM-DDTHH:mm:ss.sssZ`. The interval is half-open, `[from, to)`, at most 31 days long, with an end at or before the observation timestamp. The default is the preceding seven days. `window.requested` contains `from` and `to`. `window.effective` contains the intersection with the preceding 90 days, or null if empty. Reads also require `expiresAt` strictly after observation. Details apply the same visibility policy across retained history.

One observation timestamp supplies `coverage.generatedAt`, window comparison, expiry comparison, and state classification. Stored `open` operations are `in_progress` before 30 minutes and `incomplete` from exactly 30 minutes onward. The other states are `succeeded`, `failed`, and `cancelled`. Open observations have null terminal measurements. A later terminal write can supersede an incomplete observation. Reads leave claims and telemetry records untouched.

Coverage also includes `collectionStartedAt` (null absent an explicitly known rollout timestamp), `retentionDays` (90), `mode` (`best_effort`), and `sdkRetryCoverage` (`partial`). The retention boundary governs read visibility. TTL and historical completeness are deferred.

Operation types are `question_generation` and `answer_evaluation`. Providers are `gemini`, `openai`, `groq`, and `unresolved` for no resolved parent provider. History accepts the five effective outcomes and the approved operation terminal stages and error categories. Unknown and duplicate parameters are rejected. Provider filters apply to the parent operation. Invocation metrics use the parent start window. [Telemetry schema](ai-telemetry-schema.md)

## Summary metrics

| Field | Values and calculation |
|---|---|
| `operations` | `recorded`, `succeeded`, `failed`, `cancelled`, `incomplete`, `inProgress`, `successRate`. Outcomes partition the recorded operations. Success rate is succeeded / (succeeded + failed), or null with an empty denominator. Each admitted operation is counted once. |
| `duration` | `sampleCount`, `averageMs`, `p50Ms`, `p95Ms` over valid terminal durations, including cancelled operations. Exact nearest ranks are ceil(0.50 × n) and ceil(0.95 × n). Valid zeroes count. Empty statistics are null. |
| `invocations` | `observed`, `succeeded`, `failed`, `cancelled`, `unobserved`, `observedApplicationRetries`, `observedSuccessRate`, `truncatedOperationCount`, `lastObservedAt`. Each captured dispatch counts even if its result was unobserved. The rate uses succeeded / (succeeded + failed). Retry ordinals greater than zero count as retries. |
| `usage` | `input`, `output`, and `total`, each with `tokens`, `knownInvocations`, and `coverageRate`. Coverage is known / captured invocations or null with no captured invocations. |
| `byOperationType` | `operationType`, `operations`, and `duration`, ordered question generation then answer evaluation. |
| `byProvider` | `provider`, `invocations`, and `usage`, ordered Gemini, OpenAI, then Groq. Unresolved-only queries have no applicable provider buckets. |
| `operationErrors` and `providerErrors` | Nonzero `category` and `count` grouped by `stage` or `provider` respectively. Ordering follows the approved enum lists. Local validation and result settlement errors belong to the workflow breakdown. |

Breakdowns include applicable zero-traffic buckets. An empty bucket describes observed traffic, with availability unknown. Truncated captures make dispatch and usage counts lower bounds. OpenAI SDK transport retries are unknown. Token totals sum reported integers via Decimal128 and exact integer combination across providers. Zero is preserved, and a null token total with a positive known count indicates safe-integer overflow. Totals with no known values are also null. Cost and inferred usage are outside the contract.

## History and detail

History sorts by `startedAt DESC, _id DESC`. Defaults are page 1 and limit 25, maximum limit is 100, and maximum offset is 10,000. Pagination includes `page`, `limit`, `totalRecords`, and `totalPages`. A valid out-of-range page returns an empty array with exact totals.

Operation rows contain `id`, `schemaVersion`, `operationType`, `trigger`, `startedAt`, `completedAt`, `durationMs`, `outcome`, `terminalStage`, `errorCategory`, `cancellationReason`, `httpStatus`, `persistenceOutcome`, `provider`, `configuredModel`, `invocationCapture`, `observedInvocationCount`, and `observedApplicationRetryCount`. The ID is canonical lowercase UUID v4. Pending counts are null, and truncated counts describe the captured prefix.

Detail adds `invocations` in captured order, up to three for generation or five for evaluation. Entries contain `invocationOrdinal`, `batchOrdinal`, `applicationRetryOrdinal`, `provider`, `configuredModel`, `startedAt`, `durationMs`, `outcome`, `errorCategory`, `upstreamHttpStatus`, `inputTokens`, `outputTokens`, `totalTokens`, `usageAvailability`, and `sdkRetryObservability`. Missing measurements remain null. Bounded database projections and explicit response serialization protect against malformed or private stored values. The routes perform no joins and expose no business identifiers, content, or raw errors.

## Query budget and measurements

Collection discovery and aggregation share a three-second driver budget. Aggregations disallow disk spilling. Exact percentiles use a database-side histogram with cumulative rank, so Node receives metric buckets. History returns a bounded page and exact count from the same aggregation.

On disposable MongoDB 8.3.4 with 25,000 mixed synthetic operations across 30 days plus boundary fixtures, the seven-day provider-filtered history measured 121 ms without and 40 ms with the temporary `{ startedAt: -1, _id: -1 }` index. Exact summary measured 328 ms and 267 ms respectively. Both plans examined 25,012 documents without the index and 5,011 with it. Results were identical. The indexed 31-day summary measured 1,400 ms. These are HTTP wall times from a single isolated run. They do not establish a production load budget or provision any index.

Writes may change results between HTTP requests, including page offsets and effective states. The API provides no cross-request snapshot. A budget or memory error produces a safe failure rather than approximating the percentile.

## Client usage and rollout

Use `getAdminAIMonitoringSummary({ capability, signal, ...filters })`, `getAdminAIMonitoringOperations({ capability, signal, ...filters })`, or `getAdminAIMonitoringOperationDetails(id, { capability, signal })` from `client/src/services/adminAIMonitoringService.js`. The service uses existing administrator authentication and cancellation, validates the full success contract, and returns the inner `data`. Invalid payloads raise the existing `malformed-response` error. Existing authorization-loss handling and safe error statuses are preserved.

Recording defaults to disabled. The local PrepX deployment has recording explicitly enabled after verified provisioning and a backend restart. Read visibility is limited to 90 days, and TTL is deferred. Admin reads cannot create infrastructure or enable TTL. [Recorder activation](ai-telemetry-recorder.md) · [PrepX deployment record](ai-telemetry-provisioning.md#prepx-deployment-record)

The protected administrator pages are `/admin/ai-monitoring`, `/admin/ai-monitoring/operations`, and `/admin/ai-monitoring/operations/:operationId`. They display UTC timestamps and distinguish unavailable monitoring from empty history. Dashboard filters carry forward to history. Returning from details restores listing filters and pagination within the current administrator session. Detail renders captured invocations in their recorded order and clears previously loaded details when a refresh returns 404.
