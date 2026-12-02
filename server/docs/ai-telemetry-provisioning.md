# PrepX telemetry provisioning

Provisioning prepares the collection for read-only monitoring and later recorder activation. It requires separate approval for database changes, recorder activation, and TTL. The recorder, repository, and application startup do not provision collections or indexes.

## PrepX deployment record

PrepX uses the local MongoDB 8.3.4 standalone and the `ai_interview_platform` database. The approved maintenance window produced a 16,480-byte compressed archive at `D:\MongoBackups\PrepX\prepx-full-20261202-080755-110-3001c3e2.archive.gz`. Its SHA-256 is `0c8f6c3f9b977c9eb6437b0e9bd417f666a5a086e82c21e98095294bcf9a71ee`. A disposable restore matched all four source collections and 43 documents, including per-collection counts, index definitions, and collection options. Earlier archives were preserved.

Provisioning created `ai_operations` with the default `_id_` and the `{ startedAt: -1, _id: -1 }` index. A repeat dry run found no pending changes. PrepX recording was subsequently enabled with `AI_TELEMETRY_ENABLED=true` and a backend restart. The opt-in still defaults to disabled for other deployments. The final read-only verification found an empty collection, so live persistence remains unverified. Disposable MongoDB with mocked providers verified the recording path. [Activation, shutdown, and deactivation](ai-telemetry-recorder.md#persistence-and-activation)

The deployment decision retains 90-day read visibility and defers TTL. MongoDB can retain records after the administrator API hides them. No automatic deletion policy is active. Monitor telemetry storage independently of the visible history window.

## Target and dry run

From the `server` directory, run the read-only inspection.

```powershell
node scripts/provisionAITelemetry.js --database ai_interview_platform
```

The command reads `MONGO_URI` from the process environment or the server's `.env` if the variable is unset. It checks the exact database name, the local MongoDB endpoint, and standalone topology before inspecting `ai_operations`. The database principal must be able to run these checks and list collection and index metadata. Apply additionally requires the narrow create-collection and create-index permissions. Connection strings and raw driver errors are excluded from command output.

Disposable runs instead require the existing `AI_TELEMETRY_TEST_URI`, `AI_TELEMETRY_TEST_PID`, and `AI_TELEMETRY_TEST_DBPATH` guards. Pass the exact synthetic name from the URI. The procedure rejects any other database names. Unexpected collection options and indexes require review before apply, including an existing TTL index or a sort index with partial, sparse, unique, hidden, or nondefault collation options.

## Backup and approved change

1. Verify the effective database identity and MongoDB service PID again. Agree on a window to pause all application and other writers to the database before starting the backup. A standalone logical dump does not provide a cross-collection snapshot while writes continue.
2. Use MongoDB Database Tools to create a uniquely timestamped compressed archive of the approved database in the approved backup directory. Scope the dump with `--db ai_interview_platform` and `--archive=<unique-path> --gzip`. Use protected authentication configuration if credentials are required. Preserve older backups. Record the archive path, successful exit status, byte count, and SHA-256.
3. Verify restore with `mongorestore --archive=<archive> --gzip` against a separately verified disposable loopback instance. Remap the namespace using `--nsFrom ai_interview_platform.* --nsTo <unique-restore-database>.*` and compare collection record counts and indexes. An unverified backup blocks provisioning.
4. With approval and a verified backup, execute the scoped provisioning command. Re-run the dry run afterward. It should report both indexes and an empty plan.

```powershell
node scripts/provisionAITelemetry.js --database ai_interview_platform --apply
node scripts/provisionAITelemetry.js --database ai_interview_platform
```

Apply creates the ordinary `ai_operations` collection if absent and retains MongoDB's `_id_` index. It creates only the approved `{ startedAt: -1, _id: -1 }` index when missing. A compatible equivalent with a different name is accepted. The command can be rerun after partial completion and performs no drops. A new empty collection makes authorized reads return empty history while recording stays disabled. An empty compound-index build is expected to have little impact. If intervening writes populate the collection, recheck the write-pause window before attempting the index build.

## Rollback and retention

If provisioning fails, inspect again to identify any completed change. Leave the recorder disabled. An unused index or confirmed-empty collection may remain in place. Removal requires a separate, explicit operator decision after verifying the namespace and contents. Never drop the collection to roll back when telemetry records exist. Restore verification and any emergency restore must use separate destinations unless an explicit recovery plan authorizes otherwise.

Storage begins with collection and index overhead. After activation, growth depends on the number and serialized size of operations and their invocation arrays. The proposed 90-day read visibility window does not delete data. Storage can continue growing until an independently approved deletion policy is active. A future TTL proposal would use `{ expiresAt: 1 }` and `expireAfterSeconds: 0`. Neither this command nor recorder activation creates that index.

The recorder calculates `expiresAt` at admission. Terminal updates preserve it. Administrator reads apply the visibility cutoff even without a TTL index. With TTL enabled, MongoDB makes physical deletion asynchronous, so an expired record can remain stored after it becomes invisible to administrators. Removing the TTL index would stop future TTL processing. It cannot recover deleted records. The pre-provisioning PrepX backup does not contain telemetry, so verify a fresh telemetry-inclusive backup before enabling TTL if telemetry has accrued. Recount eligible records immediately before any approved change.

The guarded MongoDB integration suite tests the proposed TTL index in its own disposable database with the default TTL monitor settings. It verifies immutable expiry, visibility before deletion, eventual removal of expired synthetic documents, and continued reads and writes for nonexpired records.
