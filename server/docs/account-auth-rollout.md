# Account authentication rollout

## Coordinated cutover

1. Drain authentication traffic and protected requests from the existing API fleet. Deploy the new issuer and verifier together to every API instance before restoring traffic. Keep clocks synchronized and preserve the configured JWT secret and lifetime across the fleet.
2. Restore traffic and have users sign in again when their pre-cutover tokens receive a 401. Verify fresh login and a protected request, and confirm an administrator route still uses the database role.
3. Monitor login success and protected-route 401, 403, and 5xx rates without logging credentials, tokens, or JWT claims.

## Rollback

Prefer a rollback build that retains the new account-state and JWT verification rules. If restoring the legacy verifier is unavoidable, pause authentication traffic and confirm that all accounts are active and that there are no outstanding revocation requirements. The legacy verifier ignores account status and account versions, and with the previous signing key it can accept unexpired legacy tokens again. Coordinate a signing-key rotation through the existing secret-management process before restoring traffic to the legacy fleet so existing sessions are invalidated. Require every user to sign in again. After suspension or revocation becomes operational, retain an enforcement-capable build as the rollback target.

## Future conditional backfill

Inventory accounts by field existence and BSON type using raw reads. Values are defaulted in authentication only when genuinely absent. Review malformed or inconsistent rows separately, including explicit null status or version counters. A null change timestamp is valid for an account with no recorded status change.

For a future backfill, use small, repeatable batches. For each validated row, build a single conditional update keyed by user ID and guarded by the observed account state. Use `$exists: false` for each missing field and match both the observed value and exact BSON type of fields already present. Use the aggregation `$type` expression inside `$expr` so arrays containing a scalar of the expected type cannot satisfy the type guard. Set only missing fields whose defaults preserve the validated state. If a concurrent write causes the guard to fail, reread and revalidate before retrying. Verify field types, missing-field counts, and unchanged counters afterward.

## Status transitions

Status writes update status, change timestamp, status version, and authentication version atomically with their audit event and receipt. Both transitions advance the authentication version. Protected writes and AI operations recheck the originating identity at the operation checkpoints documented in [Account status operations](account-status-operations.md). Suspension after the last successful checkpoint can still race with a write or dispatch.
