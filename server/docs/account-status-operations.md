# Account status operations

Suspension, reactivation, and administrator step-up are disabled unless `NODE_ENV=production` and `ACCOUNT_STATUS_MUTATIONS_ENABLED=true`. Treat live activation as a separate release decision.

## Activation prerequisites

1. Complete the coordinated JWT cutover and verify current-role enforcement across the API fleet. Keep API and database clocks synchronized.
2. Explicitly provision the `account_status_audit` collection in the intended environment. Confirm the built-in unique `_id` index, which indexes the event ID. Use separate, scoped API, exporter, and audit-reader credentials. Keep archive permissions out of the serving API. Grant the exporter the collection-level read and write access it needs for source confirmation, acknowledgment, archive insertion, and confirmation. MongoDB collection permissions alone do not restrict updates to specific fields. Control the exporter executable and its credential accordingly.
3. Verify journal acknowledgment on the write path and on the exporter in an isolated environment using the release MongoDB configuration. All durability-sensitive writes require `w: 1` and journaling. A deployment that cannot honor those settings must keep the switch off. For a topology where failover durability is required, verify and adopt an appropriate majority write policy before activation. The implemented guarantee is local journal durability.
4. Exercise archive delivery, restart recovery, backups, and backlog alerts. Confirm capacity for the anticipated rate, especially when archive delivery is delayed. Alert on pending counts and oldest pending age, capacity denials, invalid events, archive collisions, and failed confirmations or acknowledgments.
5. Verify the in-flight safeguards below on the complete release candidate before activation. The actor is reread immediately before the conditional target write. MongoDB standalone provides no atomic authorization across actor and target documents. Verify operational security controls and account for the remaining race as part of release sign-off.

Keep the gate disabled until production security sign-off covers those prerequisites, including archive access controls, alert ownership, and an enforcement-capable rollback target. Passing the release-candidate checks establishes implementation readiness.

Disable the release flag on all instances to pause these endpoints. Keep JWT account-state enforcement applied. Already pending audit events can still be exported by an authorized operator.

## Client contract

The administrator listing includes `accountStatus` on each row. The optional `accountStatus=active` or `accountStatus=suspended` filter applies before counting and pagination. Unfiltered reads include malformed records as `unknown`. The details response adds `accountStatusVersion` and `accountStatusChangedAt` to the user, with null values for unknown state, and returns the server's `accountManagementAvailable` boolean under `data`. Coordinate the admin client and API deployment because the client validates these response shapes exactly. The availability flag describes the release gate. The mutation API still enforces authorization and target eligibility.

Each endpoint is a JSON POST under `/api/admin/users/:userId`. Use the current administrator bearer, a UUID `Idempotency-Key`, a target ObjectId, and an exact body with no query parameters.

| Endpoint suffix | JSON body | Success data |
|---|---|---|
| `/account-status/step-up` | `password`, `action` (`suspend` or `reactivate`), `reason`, `expectedVersion` | `proof`, `expiresAt` |
| `/suspend` or `/reactivate` | `reason`, `expectedVersion`, `confirm: true` | `userId`, `previousStatus`, `accountStatus`, `accountStatusVersion`, `changedAt`, `requestId`, `auditEventId`, `replayed` |

Send the proof in `X-Admin-Reauth` for either mutation. Its five-minute lifetime and audience are specific to these actions. It binds the actor, bearer session, authentication version, target, action, key, expected status version, and SHA-256 digest of the trimmed reason. Use 1–500 Unicode code points after trimming and omit control characters. Reasons are archived for authorized audit review and must contain no secrets or interview content. Endpoint responses use `Cache-Control: no-store` and return `{ success: true, data }` on success.

Errors use `{ success: false, code, message }` with 400 `INVALID_REQUEST`, 404 `USER_NOT_FOUND`, 409 `TARGET_INELIGIBLE`, `STATUS_CONFLICT`, or `IDEMPOTENCY_CONFLICT`, 422 `REAUTH_FAILED`, 428 `REAUTH_REQUIRED`, 429 `RATE_LIMITED`, 503 `TEMPORARILY_UNAVAILABLE` or `OUTCOME_UNKNOWN`, and 500 `INTERNAL_ERROR`. Existing authentication and administrator authorization errors retain their existing envelopes. A wrong password leaves the bearer session intact.

For 428, obtain a fresh proof with the same operation fields and key. For `OUTCOME_UNKNOWN`, keep the original key and payload, including the original expected version. An exact replay within 24 hours returns the committed receipt with `replayed: true`, including the original request ID, event ID, and timestamp. An operation whose first response was lost may recover via this path. After the window expires, use an authorized audit investigation to establish the outcome of an unresolved request.

The administrator UI keeps unresolved operations only in the current details view's memory. Closing the dialog keeps reconciliation available in that view and clears the password. Navigation, reload, or loss of the originating session discards the operation context. These events do not establish whether a mutation committed. A status refresh alone cannot identify the original outcome. Use authorized audit investigation if reconciliation context is lost.

## Capacity and rate limits

Each target can hold 32 pending events and 64 receipts. Unexpired receipts are never evicted for capacity. Expired receipts are pruned on a subsequent successful transition. Pending events are independent of receipt expiry and remain until confirmed delivery. A full outbox, full receipt set, or insufficient BSON headroom blocks a transition. Event IDs, original response fields, and actor-scoped keys are internal to the outbox or receipt storage.

Each process allows five step-up requests and 15 combined mutation attempts per authenticated actor per 60-second fixed window. The two lanes are separate, count failed and malformed requests that reach the gate, and each cap tracked actors at 2,048. A full lane denies a new actor until entries expire. Process restarts reset the counters and each instance maintains its own counters. Use an upstream shared limit before relying on a fleet-wide threshold.

## Audit delivery and recovery

Run `exportAccountStatusAuditBatch` from a separately controlled process connected with the designated exporter credentials. Invoke one batch at a time and resume with `nextAfterId` when present. Start another sweep from the beginning after reaching the end, as users can have more than four pending events. A batch scans at most 50 users and considers at most four events per user. Review the bounded counters for invalid pending events, source failures, archive conflicts, archive failures, and acknowledgment failures. The observed pending count covers the scanned samples only.

The exporter journal-confirms the exact source event, inserts it into the archive by event ID, and then journal-acknowledges delivery on the source user. A duplicate event ID gets one conditional confirmation attempt that matches the existing event. Confirmation writes update an internal fence, and the audit content is preserved. If the exporter stops after archive insertion, the pending event remains and the next sweep can confirm the identical archive record before removing it. Keep conflicts and failed deliveries pending for an authorized investigation. Retain pending events until delivery, and retain archive records and backups until an approved retention policy is applied. There is no automatic archive expiry.

Denied, failed, and uncertain requests use sanitized process security logs with a server request ID, operation, status, and category. These logs are best effort and depend on the configured log collector. Successful transitions use the journal-acknowledged same-document outbox and do not depend on that collector.

## In-flight authorization and evaluation recovery

Protected mock-session creation, autosave, completion, interview and question writes, generic result writes, and profile updates recheck authorization just before the write. Question generation checks again before provider dispatch, at Gemini retries after backoff, and before returning a preview. Evaluation checks before claiming, before each provider batch, and before persisting success. Each checkpoint requires a valid active account on the primary and the original bearer authentication version. A suspension that lands after a checkpoint can still race with its write, dispatch, or response. Already-dispatched external work may continue or incur charges even when its local request is cancelled.

New evaluation claims have a ten-minute lease, which allows for the configured provider deadline of up to five minutes and local work. A POST for the owned session can settle one expired claim as `failed` with `evaluation_interrupted`. The conditional update matches the observed attempt number, start time, and lease and checks expiry against MongoDB time. GET remains read-only. Recovery returns the existing failed status envelope and leaves a subsequent retry to an explicit request within the original attempt limit. Claims made before this rollout have no lease and require operator investigation if still pending.

If evaluation detects revocation, an authorization lookup failure, or a client disconnect after claiming, it attempts to settle only its own pending claim. Cleanup leaves saved answers and prior results intact. An unconfirmed cleanup leaves the lease available for bounded recovery. Finalization requires the same live claim, so a late worker cannot overwrite a recovered or newer attempt. Deploy the updated evaluation handlers across the fleet before relying on lease recovery and keep application and database clocks synchronized.

## Manual verification for A5.7I

1. Use an isolated release-candidate API and disposable MongoDB database with synthetic administrators and regular users. Seed legacy, active, suspended, and malformed account state. Begin with the release flag off. Verify that status display, filtering, and return navigation work and that actions are unavailable.
2. After the activation prerequisites are met in that environment, exercise the real release gate. Check keyboard focus, Escape, accessible validation, wrong passwords, and session replacement. Suspend and reactivate only synthetic fixtures. Confirm that an existing token remains revoked after reactivation and a fresh login works.
3. Simulate a lost mutation response through the test transport. Reconcile from the original details view and confirm that the same key returns one receipt and one audit event. Verify that a status-only refresh leaves the operation unresolved. Use mocked providers and synthetic evaluation sessions to verify the pending check and explicit retry.
4. Restore the gate to disabled and remove the disposable data when verification ends.
