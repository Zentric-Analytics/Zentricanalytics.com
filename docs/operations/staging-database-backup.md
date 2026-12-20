# Staging database backup and recovery

## Design

The dedicated `zentric-staging-database-archive` Render Cron runs at 01:00 UTC and is separate from the five-minute outbox/activation Cron. It checks the approved private Staging host and database before running PostgreSQL 18 `pg_dump`, encrypts the stream with AES-256-GCM, wraps a fresh data key with the versioned RSA-OAEP-SHA256 public key, and writes only ciphertext to a private R2 backup bucket. R2 objects are read back and SHA-256 checked before a completion receipt is written. R2 lock and lifecycle rules are read from Cloudflare's read-only account API during every run; the archive job fails closed unless the exact class prefixes and retention values are active.

The archive object is reused for daily, Sunday weekly, and first-of-month monthly retention by writing the same ciphertext into each applicable class prefix. The effective R2 requirements are: daily lock 30 days / expiry 31 days; weekly lock 90 days / expiry 91 days; monthly lock 366 days / expiry 367 days. The extra day lets lifecycle deletion occur after the full approved retention interval. Pre-migration archives are release-SHA-addressed, never auto-expire, and remain until the existing release-recovery policy supplies a retention decision.

The separate `zentric-staging-quarterly-restore-drill` Cron runs at 04:00 UTC on the first day of January, April, July, and October. It has no Staging database URL. It retrieves the newest successful daily archive from R2, verifies the receipt, ciphertext checksum, GCM tag and plaintext checksum, then restores into a loopback-only ephemeral PostgreSQL 18 instance in its disposable container. It runs the existing aggregate-only restore check and writes evidence back to R2. January also records the annual recovery exercise. Temporary plaintext and database files are removed when the container exits.

## Secret and service separation

Configure these only as Render secret environment variables, never in this file or Git:

- Archive Cron: the Staging database connection, expected private DB host, R2 object writer credentials, Cloudflare read-only R2-configuration token, RSA public key and key reference.
- Restore Cron: separate R2 object access credentials, Cloudflare read-only R2-configuration token, RSA private key and (if encrypted PEM) its passphrase. It must not receive `DATABASE_URL`, `MIGRATION_DATABASE_URL`, app credentials, mail keys, or worker secrets.

Use a dedicated private Staging backup bucket. R2 S3 credentials are bucket-scoped, not prefix-scoped; the existing R2 bucket also holds applicant documents, so sharing it would give the archive runner unnecessary access to those objects. Cloudflare's configuration API token should be read-only and limited to R2 bucket configuration for this one backup bucket. Never place the private key in the archive service.

## Deployment gates

The example Render Blueprint is deliberately not synced or provisioned. Before enabling either Cron, the owner must approve its paid minimum, the extra R2 bucket, and key custody. Install the exact lock and lifecycle rules from `retentionRulePlan()` on the new bucket; do not apply rules to the shared applicant-document bucket. Add at least 1 GB temporary headroom plus 1.25 times the database size to the restore Cron plan after measuring actual Staging database size and restore memory/time. The proposed 01:00 UTC archive time remains provisional until a real duration/resource observation shows it does not interfere with Staging workload.

The Cloudflare Worker monitor in `infra/cloudflare/staging-backup-monitor/` runs at 05:00 UTC, checks today's receipt plus the matching archive object metadata, and sends at most one missing-backup alert per UTC date with a Resend idempotency key. Configure its R2 binding to the dedicated backup bucket and a domain-scoped Resend sending-only key plus an approved alert sender/recipient as Worker secrets. The Worker has no HTTP email endpoint. The account's existing Workers Free allowance supports this one daily Cron trigger; do not enable paid Workers features.

The database archive environment must use a least-privilege private backup identity with `pg_dump` read rights. The current application credential must not be assumed suitable until the database grants are independently verified. Cloudflare access, PostgreSQL roles, key custody, bucket lock/lifecycle settings, backup duration, and actual network reachability must be verified before a first run.

For a pre-migration run, configure `STAGING_BACKUP_MODE=pre-migration`, `BACKUP_EXECUTION_CONFIRM=staging-pre-migration-backup`, and the approved 40-character release source SHA. Preserve that archive without a lifecycle rule until the applicable release-recovery retention has been approved and encoded. A migration release must still use its existing maintenance fence and final receipt controls.

## Current limitations

- Render Cron services and a new R2 bucket require explicit incremental-cost approval before provisioning.
- Staging PostgreSQL ingress is private but the existing external IP allowlist is empty; direct read-only access from this environment was denied. The restore drill is intentionally designed not to connect to Staging.
- The existing registered Render SSH endpoint timed out from the owner workstation, so database role/size and 01:00 workload timing have not been independently observed here.
- No end-to-end archive, quarterly restore, notification, or staging deployment result is claimed by source-level tests.
- `hr:release` now verifies the exact protected pre-migration receipt, manifest, source revision, current retention configuration, object metadata, and full object SHA-256 before any fenced Staging migration. The Staging application therefore needs a separate bucket-read-only credential and the Cloudflare configuration-read token; these are not in the current service configuration.
- The monitor and release-receipt integration are source-level only; their Cloudflare/Render credentials and deployment have not been configured.
- The December 19 protected local encrypted archive remains a separate recovery copy and must not be deleted.
