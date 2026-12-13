# Staging deletion manifest draft

**DRAFT — NOT AUTHORIZED FOR PERSISTENT EXECUTION**

The evidence below comes from isolated PostgreSQL 17. Live PostgreSQL 18 inspection, a real backup and restoration, and approval of the exact persistent operations remain pending. The synthetic reset rejects every connection outside its named loopback database. Keep the guard intact.

## Targets

- GitHub `Zentric-Analytics/Zentricanalytics.com`, branch `dev`.
- Render web service `srv-d8s6ovvavr4c73fctksg` and private PostgreSQL `dpg-d8s9itj6sc1c73c6vsl0-a`, Staging Workspace.
- Relevant cron `crn-d9lrvgou01pc738ooh3g`, HR Email Outbox - Staging, confirmed active on a five-minute schedule.
- Current live revision `9fdaad63cb84dc4c7e0a50d7da40a2bfe20d0e3a`, Render deployment `dep-dcelfa8n74is738qe15g`.
- Implementation revision `3092f7865dbf602a2af030072d350102f91794c3`, migration `20261213150000_remove_retired_enterprise_architecture`.

## Schema and data register

The source migration lists all planned table, column, explicit constraint, trigger-function and enum removals. The synthetic before and after PostgreSQL catalogs expose the dependent objects automatically removed by PostgreSQL. An additional catalog comparison must reconcile actual staging objects and any private schemas to those exact lists. Both local paths had only the `public` application schema.

- [Exact tested forward SQL](../../prisma/migrations/20261213150000_remove_retired_enterprise_architecture/migration.sql)
- [Forward SQL checksum](SHA256SUMS.txt)
- [Full removed PostgreSQL object register](assets/removed-objects.tsv)
- [New PostgreSQL catalog objects](assets/added-objects.tsv)
- [Removed Prisma models](assets/removed-prisma-models.txt)
- [Exact synthetic reset SQL](assets/reset-staging-variant-rehearsal.sql)
- [Synthetic row counts before](assets/before-row-counts.tsv) and [after](assets/after-row-counts.tsv)
- [Read-only staging inventory SQL](assets/staging-read-only-inventory.sql)

The staged execution SQL must recheck the target service and DB identity, PostgreSQL version, migrated revision, owner identity, retention decisions, before-counts and backup digest at the specified release window. Explicit groups use `RESTRICT`, with a single transaction for logical reset and an explicit transaction for DDL. The rehearsed mode locked the named tables in exclusive mode before snapshots and verification. The migration refuses populated retirement targets. A separate staging-approved mode must account for busy writers, provider side effects, timeouts, transaction failure, and existing checks and permissions.

## Required protected records

Resolve the existing primary by the canonical company, protected designation, active status, current same-company ADMIN grant, real permission set, password hash and enrolled MFA. Confirm the role and ownership evidence without exporting identifiers or credentials to shared logs. Check for a linked employee dependency and stop for review if present. Preserve exact existing account, company and effective grants. Review the same-tenant role catalog, company settings, contact retention authority and rules, hiring ownership, any still-used recruitment policy, and existing number sequences individually. Preserve the two protected legacy numbering tables and their release-verified immutable triggers. Unlike staging, the synthetic input did not include the staging-only counter fence. Keep the active global or technical counters where required to prevent reissuing identifiers already in provider or recovery history. Record the key and exact reason for each retained nonempty administrative configuration table. The password and MFA audit evidence and login history for the primary must survive according to approved security and retention decisions. Existing sessions and unused invitation secrets can be revoked under the approved manifest.

The synthetic plain restore had one designated account and a qualifying ADMIN grant, without a usable password/MFA fixture. The controlled rehearsal supplied synthetic credentials to that existing synthetic row before taking preservation snapshots. In staging, verify the existing state without changing it.

## External inventory and reconciliation

From trusted staging access, reconcile storage metadata for candidate uploads and employee documents against exact private object keys, versions, delete markers, scanner/quarantine objects, retention locks and provider-side orphan objects. Compare staging account, bucket and prefix identity before issuing any external command. Obtain legal disposition for held objects. Keep the approved recovery copy separately encrypted and verify its contents and restore path. Delete only approved exact versions and verify by version listing or equivalent provider evidence. The database and provider operations have separate transaction boundaries. Persist a restricted deletion receipt that supports idempotent retries and reconcile each provider and database entry before declaring completion.

Freeze email sends and scheduled publication, then inventory each queued, leased, retryable and held intent and any provider-scheduled work. Reconcile deliveries already accepted by the provider according to retention. Cancel only applicable outstanding sends and revoke obsolete staging credentials after mapping retained consumers. Review storage access, backup, scanner, email, and worker secrets without exposing their values. Exact live keys, versions, queue counts, cancellation IDs, credential references and retention releases are pending. The reset rehearsal had no live provider access.

Any staging operation that would override an immutable-history trigger boundary needs an explicit disposition and approval. The synthetic transaction temporarily disabled only `HrEmailDispatchEvent_no_truncate` and re-enabled it before commit. A staging plan must establish whether that same transition is needed and separately approved, including how email custody evidence will survive.

## Release sequence after final authorization

1. Secure private inspection access and verify the actual live baseline, migration history, active app and worker dependencies and healthy status.
2. Confirm retention and backup scope, take a verified off-database recovery backup, restore it in isolation, rehearse exact SQL and compare expected and observed results with exact object and row manifests.
3. Deliver the checksum-bound manifest and interruption window to the owner. Obtain explicit final authorization before the remote push or destructive execution.
4. Hold staging auto-deployment and stop web readers/writers, the outbox cron, any in-process worker and integrations that could mutate data. Verify the fence and drain or hold outbound jobs. Use temporary provider controls, with no permanent maintenance subsystem.
5. Push the approved final source to GitHub `dev` through the owner-approved merge from the feature branch. Verify the exact remote revision. Under the verified writer fence, take and validate the final pre-change recovery snapshot, run the exact protected reset and migrations, and reconcile storage/mail operations in the order approved for each recoverability boundary.
6. Verify the new ledger, sole application schema, retired object absence, primary and role preservation, zero operational counts, and constraints. Deploy the same compatible application SHA. Keep the migration outside the rolling online allowlist until its separately approved operation is complete.
7. Verify service release and readiness, smoke public/auth and protected routes, re-enable approved workers, and reconcile jobs and external effects. Release the clean staging environment for owner browser acceptance.
8. On failure before commit, roll back the relevant transaction and validate the fence. After the physical DDL commits, recover with the compatible saved database snapshot and code together, or a verified forward fix. Restore requires a restorable protected copy for already deleted external objects. Never point the older runtime at the reduced catalog.
