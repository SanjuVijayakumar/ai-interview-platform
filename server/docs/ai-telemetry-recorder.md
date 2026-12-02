# AI telemetry recorder

Question generation and answer evaluation accept an explicitly injected recorder at composition. The application starts without a recorder by default. Enabled recording reuses the established application MongoDB connection.

## Workflow boundaries

Question generation admits a `generate` operation after request validation, ownership verification and loading the required interview and user context. Authentication runs before the handler. Provider configuration resolves inside the operation. The controller records success only when Express emits `finish` for the validated preview after the final authorization recheck. The finish event supplies the actual HTTP status and indicates server-side completion. Browser receipt is unknown. A premature `close` records caller disconnection unless a terminal failure or authorization outcome has already been determined. Owned listeners are removed at finalization. Saving a preview uses the ordinary question CRUD route.

Evaluation admits an operation after the conditional claim succeeds. Initial requests use `initial_claim`, and explicit retries use `explicit_retry` with a new UUID. Cached, pending, rejected and conflicting requests and expired-claim recovery without a new claim bypass admission. Evaluation records one batch ordinal per SDK dispatch, with a maximum of five recorded batches and application retry ordinal zero. Locally scored blank answers require no SDK call.

| Persistence outcome | Observation |
|---|---|
| `completion_confirmed` | This claim's conditional completion returned the saved result. |
| `failure_confirmed` | This claim's conditional failure settlement returned the saved result. |
| `claim_lost` | Conditional settlement returned no match, with no ambiguous completion write outstanding. |
| `write_unconfirmed` | A settlement write failed and the route could not confirm this claim's terminal write. |
| `not_attempted` | The admitted operation stopped before any settlement write was attempted. |

A later read may return the result of another worker. Only a confirmed completion write for this claim counts as telemetry success. The route distinguishes lease expiry, caller disconnection, authorization loss, and the evaluation or provider deadline. A disconnect during settlement leaves settlement classification to the conditional writes. A disconnect after confirmed completion preserves success. The telemetry response observer keeps an early finish or close signal, then publishes the terminal snapshot after the handler settles. It waits asynchronously for up to one second once the handler exits if neither signal has arrived. On expiry, status is null. No telemetry write or response-observation timer is awaited by the request handler.

## Provider dispatch and usage

Adapters accept optional internal `telemetry` and `batchOrdinal` inputs. The provider factory and adapter return values keep their existing shape. The adapters start a capture immediately before the SDK method call, with application retry ordinals assigned at dispatch. Configuration, authorization rejection, planned retries, interrupted backoffs, and undispatched batches do not emit invocation entries. Invocations finish at most once. Late callbacks after operation finalization are ignored. The recorder measures duration using its monotonic clock.

| SDK dispatch | Usage fields | Retry observability and HTTP status |
|---|---|---|
| Gemini `models.generateContent` | `usageMetadata.promptTokenCount`, `candidatesTokenCount`, `totalTokenCount` | Single transport configured. The installed SDK exposes status on HTTP errors and headers on successful generation responses. Successful HTTP status stays null. |
| OpenAI `responses.create` | `usage.input_tokens`, `output_tokens`, `total_tokens` | Existing SDK retries remain active and their count is unknown. The adapter observes the SDK promise's raw HTTP status when available. |
| Groq `chat.completions.create` through the OpenAI SDK | `usage.prompt_tokens`, `completion_tokens`, `total_tokens` | Existing zero SDK retries remain configured. The adapter observes the SDK promise's raw HTTP status when available. |

Gemini generation retains up to three application invocations, the existing two- and four-second backoffs, 503 retry eligibility, the shared deadline, and authorization and abort checks. Evaluation uses no application retries. The adapters retain reliable usage from parsed SDK responses, including responses classified as refusals, incomplete or invalid. SDK errors carry normalized category and available HTTP status. Error bodies are excluded from usage extraction. Counts use safe integers from zero through one billion. Missing values and invalid counts stay null, and totals are copied only when reported. No token estimates, raw usage fields, request IDs, provider-reported model names or costs enter telemetry. Groq uses the existing exact-match registry, and unapproved configured model identifiers become null before provider metadata reaches the recorder.

## Differences from the A7.2 design

The existing schema version, recorder interface and repository provisioning guard are retained. Version 1 now permits `persistence_failure` with `failure_confirmed` at `result_settlement` when a completion write failed and the same claim's failure write was confirmed. The bounded HTTP observation window lets evaluation keep one immutable terminal snapshot while distinguishing its workflow settlement from the response status.

## Recorder interface

`createAIOperationRecorder(options)` accepts an injected repository, UTC Date clock, monotonic clock, UUID generator, diagnostic emitter and internal limits. Call `start({ operationType, trigger })` only at admission. It returns a handle with the following members.

- `id` is the generated UUID or null on a disabled handle.
- `resolveProvider({ provider, configuredModel })` takes the trusted configured identifier. The recorder retains only a known registry identifier, and snapshots contain the approved display label or null.
- `startInvocation({ batchOrdinal, applicationRetryOrdinal })` is called at actual SDK dispatch. Batch ordinal is required for evaluation, absent for generation, and starts at one. Retry ordinal defaults to zero and increments for dispatched Gemini generation retries. The returned handle exposes `ordinal` and `finish({ outcome, errorCategory, upstreamHttpStatus, inputTokens, outputTokens, totalTokens })`. Null ordinal denotes a disabled invocation. Dispatches are sequential within a logical operation.
- `finalize({ outcome, terminalStage, errorCategory, cancellationReason, httpStatus, persistenceOutcome })` takes the observed workflow outcome. It returns whether a terminal snapshot was queued. It seals the handle even when validation or queue admission fails. Provider success alone cannot finalize a workflow.
- `dispose()` releases the active operation without a terminal write. If its start was persisted, the operation remains open for later read-time classification.

The recorder uses one ID and computes `expiresAt` from the admission timestamp. The default interval of 90 days is proposed pending release approval. An injected interval supports tests. Completion and invocation wall times are clamped against earlier lifecycle times. Durations come from the monotonic clock, preserve zero and omit invalid readings. An invalid admission wall clock prevents recording. At most three generation invocations or five evaluation batches are retained. Overflow or invalid entries seal invocation capture as truncated and preserve the valid prefix. A still-running invocation can be recorded as unobserved if a failed or cancelled operation finalizes.

The default active-operation cap is 256. Capacity is released by finalization, disposal or shutdown. Abandoned entries are reclaimed lazily on admission or handle use after 30 minutes by default. This needs no per-operation timer. Late handle callbacks are ignored. A persisted abandoned start is outside the recorder’s ownership and remains open.

## Queue, deadlines and shutdown

The queue holds at most 256 waiting snapshots and two unsettled writes by default. Admission is synchronous. Defensive copies keep caller changes and injected repository changes from mutating the queued state, including mutable Date objects. Writes drain in FIFO order. When waiting capacity is full, a terminal snapshot displaces the oldest waiting start if one exists. Otherwise the incoming snapshot is dropped. In-flight writes are never displaced.

The installed Mongoose 9.11.2 and MongoDB driver 7.7.0 support direct driver operations with client-side `timeoutMS`. The repository shares a 250 ms default budget per attempt across verification and write commands, passing the remaining budget to the driver for server selection, checkout and command execution. It uses an existing, already-connected driver database and does not use Mongoose command buffering. The queue also requests abort at its attempt deadline. Cancellation and timeout cannot prove that a server did not commit a write. These are client-side budgets, and the queue does not promise hard settlement by the deadline. A concurrency slot stays occupied until the underlying promise settles, even if an injected repository ignores abort.

There is at most one additional queue retry for a recognized retryable or ambiguous error after settlement. No queue retry starts after the queue deadline fires or shutdown starts. Duplicate-key reconciliation is within the same repository attempt budget. Any native driver retries are subject to the installed driver and existing connection topology and settings. No application-wide settings are changed.

`shutdown()` stops admission, disposes the remaining active recording handles and allows the queue to drain for up to one second by default. At expiry it drops pending work, requests abort for unsettled writes and clears its timers. Repeated calls return the same promise. A write still unsettled is reported in the queue's active count and remains accounted for until it settles. No new process signal handlers are registered.

## Persistence and activation

`createAIOperationRepository()` is disabled by default. Deliberate activation requires `enabled: true` and an existing connected Mongoose connection. Before each attempt, it validates the complete allowlisted snapshot and validates an offline `AIOperation` document. It then checks that `ai_operations` exists as a collection on the primary. A missing collection returns `unprovisioned` and issues no write. Drop or rename of the namespace during active writes is outside this activation protocol. Quiesce the recorder before such DDL because the existence check and the write are separate commands.

After separate approval and verified provisioning, set `AI_TELEMETRY_ENABLED=true` in the backend deployment configuration and restart the backend. Only the exact value `true` enables the recorder. Unset it or set it to `false`, then restart to disable recording. Deactivation leaves stored records and indexes intact. Existing retention visibility remains independent of recording, and activation creates no indexes or TTL policy. [Provisioning runbook](ai-telemetry-provisioning.md)

On SIGINT or SIGTERM, the backend stops admitting HTTP connections and gives in-flight requests up to four seconds before closing lingering connections. The recorder then uses its existing one-second shutdown budget before the backend disconnects MongoDB. An eight-second watchdog bounds total shutdown if a component remains unsettled. Pending or unconfirmed telemetry can be lost on shutdown. Diagnostics emit only allowlisted stage, reason, event name, and count.

- Start uses `updateOne({ _id }, { $setOnInsert: snapshot }, { upsert: true })`. An existing row of any outcome remains unchanged.
- Terminal uses an upsert matching `_id`, `schemaVersion`, `operationType`, `trigger`, `startedAt`, `expiresAt`, and `outcome: "open"`. `$setOnInsert` supplies immutable admission fields and `$set` supplies only terminal fields. This can insert a terminal row whose start was dropped. It can replace the lifecycle fields only of the matching open row.
- Duplicate key during terminal upsert triggers one conditional, non-upsert update with the same filter to cover a start winning the insert race. If it matches nothing, a projected primary read distinguishes an identical replay from a conflict. Neither path changes an existing terminal record. A settled but ambiguous write is eligible for one queue retry with the same snapshot and ID.

Every write uses acknowledged write concern and single-document operations. A MongoDB write-concern error is retryable within the queue budget because the write may already have committed. The code declares no TTL, provisions no collection or indexes and deletes no data.

## Offline and disposable verification

The recorder tests use mock driver calls. The opt-in `aiTelemetryMongo.integration.test.js` suite verifies real MongoDB writes with synthetic snapshots and the real HTTP generation, question-saving and evaluation handlers. SDK responses are mocked. Supply `AI_TELEMETRY_TEST_URI` as a credential-free `mongodb://127.0.0.1:<temporary-port>/a7_telemetry_test_<hex>` URI, `AI_TELEMETRY_TEST_PID` as the disposable server PID, and `AI_TELEMETRY_TEST_DBPATH` as its absolute `.a7-mongo-<32 hex characters>/db` path. The suite verifies the target before writing, creates a uniquely suffixed test database, and drops that database during cleanup. There is no development fallback.

For command-delay, transport-disconnect and ambiguous-write tests, start only the disposable server with `--setParameter enableTestCommands=1`. Scoped failpoints simulate an occupied connection, delayed updates, a closed transport, and an error returned after a committed write. The tests compare stored BSON and command-monitoring evidence. The shutdown test holds a repository wrapper after a real write settles to verify the queue still accounts for unresolved promises. These measurements establish observed behavior on the isolated setup. They do not guarantee deadline precision or server-side cancellation on another deployment.

## Privacy and coverage

Only schema-validated, allowlisted metadata enters the queue and repository. Do not pass business records, SDK objects, credentials or content to these interfaces. Diagnostics use a fixed event name, fixed stage and reason, and saturated in-memory counts. Per-reason reports are rate-limited. Diagnostic failures are isolated. These counters and records are best effort, can be lost during an outage or crash, and cannot establish complete coverage.
