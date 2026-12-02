> Current owner-continuation amendment (December 1, 2026): K/L/M/N and the latest delivery receipt supersede earlier pending-provider, contact-timezone and connectivity statements below. Applicant source is a99cc5ab268efdf555e93b5a141e1a5fa89b45e5;3361 offline/94 isolated PG, types/lint/Next build passed. Earlier counts/source identities remain historical evidence, not the latest candidate. No live rollout is authorized.

# D. Security, database and document acceptance

## Database and recovery

The new mission owns a separate PostgreSQL cluster on 127.0.0.1:55439. Every destructive rehearsal is confined to that cluster. The old cluster/data and original migration evidence were preserved. All 75 migrations were freshly applied. Final checks matched every migration checksum, found 287 public tables and 417 validated foreign keys, and confirmed that no published migration or Prisma schema bytes changed against the baseline.

The full PostgreSQL suite includes migration/cutover, counter allocation, authority, leave, contact, documents, recruitment and new module workflows. The cutover harness initially refused the new data-directory identity. It now permits only the two exact mission-owned fixture paths, while retaining its fixed localhost/port/database guard. It does not accept arbitrary targets.

The new pg_dump/pg_restore rehearsal restored 287 tables with matching per-table counts and constraint counts in 7.727 seconds. It deliberately used --no-owner and --no-privileges. It does not establish live role restoration, private-file/object recovery, key custody, PITR, acceptable RPO/RTO or recovery from a retained independent cloud archive.

Render metadata shows both hosted databases available in Oregon, without HA. Their empty IP allowlists block external connections; this is not public ingress. Hosted read-only role SQL was refused, and Web Shell remained unable to connect. No shell command was submitted and no allowlist was widened. Effective runtime role inheritance/grants and actual application binding therefore remain unverified.

Render's documented PITR window is three days for Hobby and seven days for Pro or higher. The actual workspace plan/window, archive encryption/immutability and independent recovery permissions need evidence. The repository's seven-day minimum was not reduced to match an unverified plan. Source: https://render.com/docs/postgresql-backups.md. Private networking also requires the appropriate workspace/region/environment relationship: https://render.com/docs/private-network.md.

Before shared migration: inventory all application, cron, worker, manual, legacy, SECURITY DEFINER and prepared-transaction writers; verify separate migration/runtime privileges; secure an independently restorable backup; approve the maintenance window; fence old writers; verify the ledger and allocator safety; then allow the controlled release path. Do not run db push, destructive synchronization or generated FK drops. Preserve all historical identifiers and ambiguous leave records.

## Document security and exact provider dependency

Structural DOCX admission checks bound ZIP expansion, CRC, OPC/XML content and allowed file structure. These checks are not malware scanning. Employee-document tests demonstrate quarantine/CLEAN download authorization with synthetic local fixtures. Generic scan callbacks are now refused on shared/unknown environments and for managed objects; an authenticated secret alone cannot replace managed object provenance.

Actual employee managed-scanner acceptance requires the approved AWS account/region/provider, private bucket policy, encryption and key custody, immutable object versions, correct IAM/EventBridge delivery, authenticated callbacks, exact version/ETag/checksum matching, genuine scan tags/results, retries/alerts and expiry/access tests. A successful mocked or local CLEAN result proves none of those cloud facts.

The applicant path still needs a complete accepted quarantine/provider contract. Required implementation: immutable tenant/application/document-version identity and checksum; private quarantine object before any reviewer/candidate download; durable PENDING/SCANNING/CLEAN/INFECTED/FAILED/TIMED_OUT outcomes; authenticated provider provenance bound to the exact object/version; transactional idempotent event application and audit; no clean release on generic callback, timeout or missing result; version-bound authorization and expiring download URLs; operator retry/quarantine workflows; fail-closed download behavior; and retention/recovery rules for object copies. Cross-tenant, stale-event, duplicate-event, replaced-object, malformed callback, timeout, malicious-file and recovery tests must cover the implemented provider.

The owner must choose/approve the concrete applicant storage/scanner contract before that provider-dependent implementation can be finalized. Existing employee S3/GuardDuty code is useful infrastructure but is not a completed applicant scanning integration. No shared scanner, storage permission or real malicious upload was activated.

Current web-service health-check paths are empty. An explicit health endpoint/alert acceptance plan and monitored queue/scanner/backup failures remain release prerequisites. Configuration changes require their own authorization.
