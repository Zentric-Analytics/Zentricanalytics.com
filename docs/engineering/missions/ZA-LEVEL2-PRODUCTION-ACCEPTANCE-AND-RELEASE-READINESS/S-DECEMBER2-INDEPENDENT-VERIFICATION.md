# December2 independent source and delta verification

Final runtime e5b3bb3a573880a33d3a1e962454a84b93fc2b09. Both reports below are dated observations; later source changes require review. No live acceptance inferred.

# December 2 independent frozen-source security review

Reviewed runtime: 59fda75ed9cb8d7ea9e231c0b34a41b006a67eab. Baseline: 56324e713c097a1586b062b3a9bc97a95f41aa24. Branch and origin independently checked against AGENTS.md. Source files were read without modifying them. No Git publication, live database, browser, provider, email or payroll operation was performed by this reviewer.

## Changed implementation
No actionable defect was found in the reviewed write/read separation change. This is a bounded code review conclusion, not production acceptance or proof that an unapplied cloud policy works.

- storage/index.ts:159–181 binds SHA256 to actual upload bytes, sends the S3 checksum header, checks the response checksum, exact non-null version and ETag, and creates only an ephemeral write acknowledgement. It does not certify CLEAN. Failure cleanup uses a known exact version; invalid/missing versions are not deleted unversioned.
- verifyQuarantineUpload checks provider/bucket/version/receipt/hash/size without pending reads for AWS. Local/compatible stores retain metadata verification. The receipt is an internal adapter value, not accepted from an HTTP request or persisted as scan evidence.
- Applicant, employee-document and leave-evidence upload paths all use the common verifier. Leave verification is now inside its cleanup try/catch.
- Authenticated negative managed events match recorded bucket/key/version/ETag before terminally blocking access. They cannot release bytes and do not need a provider read that a quarantine policy can deny.
- CLEAN events independently require live exact version/ETag/size/checksum and NO_THREATS_FOUND. Applicant transactions retain audit rollback, pending-only transition, conflict and concurrent delivery controls. Employee transactions retain terminal protections and atomic leave evidence/outbox/audit writes.
- Shared AWS head/delete rejects missing, empty, whitespace and literal null version IDs before SDK calls.

## Independent controlled execution
- dec2-review-targeted: 69 tests across4 files passed, including real S3 adapter with synthetic SDK, checksum mismatch/absence, wrong bytes, missing receipts, nonimmutable versions, no pending read and compatible-store behavior.
- sql-dec2-review-managed: 11 tests across2 files passed against the expressly guarded loopback fixture. Includes exact clean metadata/tag mismatches, negative provider read denial, duplicate/concurrent delivery, application/permission isolation, audit fault rollback and local employee downloads.

## Adjacent pre-existing defects discovered and sent to implementation owner
These findings are not introduced by59fda75.

1. P2 employee actual-byte integrity: src/app/api/hr/documents/versions/[id]/route.ts:20 returned getAuthorized bytes without comparing their hash/size to immutable DB custody. Shared storage/index.ts:194–201 compared metadata.sha256 then returned GetObject body without hashing actual bytes. Applicant downloads already check actual bytes. Frozen-source synthetic SDK proof dec2-review-body-proof.json returns mismatching same-size bytes after3 fake commands, zero network. Recommend final route hash/size check before download audit/response. Parent separately reproduced GET200 for corrupted local fixture.
2. P1 DB custody integrity: last frozen hr_protect_document_version definition in20260730170000 migration:60–89 freezes original version fields but omits storageBucket/storageVersionId/storageEtag introduced in20260801000000. A PENDING-to-terminal update could rewrite those fields. Recommend a new additive NULL-safe immutable custody guard without rewriting historic migrations or records. Parent reproduced successful bucket rewrite in its dedicated failing integration test. This reviewer attempted an independent transaction proof after the parent had already applied the fix to the own fixture: it failed with expected P0001 storage custody immutable. That timing failure is preserved; it is not represented as old-state reproduction.
3. P1 managed scan/manual evidence bypass, adjacent observation: src/app/hr/admin/documents/actions.ts:84–94 manually accepts CLEAN for a managed AWS version with document.update and marks linked HrLeaveEvidence SATISFIED without an independent managed scan. Download tag checks still block unclean bytes, but the leave evidence state can be prematurely satisfied. Recommend restricting manual scan actions to explicitly permitted local fixtures (or at least prohibiting managed CLEAN), preserving managed callback as the certification path. No live exploit attempted.

## Evidence failures and correction
The first independent adjacent proof printed only a generic error; the second sanitized diagnostic attempt encountered the already-installed new own-fixture custody guard. Both rolled back their transaction. The standalone frozen storage proof initially omitted TypeScript esModuleInterop; node:path default import then failed before fake SDK calls. Correcting the standalone transpilation option (matching repository compilation semantics) produced a passing fourth run. These are reviewer harness failures, not successful production checks or source failures. All logs are preserved with unique labels.

## Operational dependencies
The new source does not install bucket policies, protect GuardDuty tags, grant cleanup IAM, correct runtime providers, prove callback/DLQ/SNS delivery, or authorize scans/deployments. Exact version cleanup remains best effort when IAM refuses; governed orphan reconciliation is still required. Existing provider metadata/gates remain the main mission owner's separately documented observations. No current object was read, uploaded or deleted by this review.

## Follow-up
Implementation owner is correcting adjacent findings. A fresh delta review must anchor the final correction commit; do not use this report alone to certify later source or new migrations. Review completed2026-12-02UTC.


# December 2 independent correction delta review

Final frozen runtime/test/migration commit: e5b3bb3a573880a33d3a1e962454a84b93fc2b09. Delta baseline: 59fda75ed9cb8d7ea9e231c0b34a41b006a67eab. This report supplements dec2-independent-review.md; it does not replace or rewrite its findings or failed harness attempts.

## Outcome
No actionable defect found in the final correction delta. The three adjacent findings identified in the first review are addressed by this commit. No live operational gate is certified by this review.

1. Employee actual-byte integrity: src/app/api/hr/documents/versions/[id]/route.ts:20–22 compares returned byte length and actual SHA256 with the DB version before successful-download audit writes and before the response. A mismatch returns423 with no-store. Provider metadata alone is insufficient. Both call sites of getAuthorized now perform final actual-byte validation (applicant path already did so).
2. Managed manual scan bypass: src/app/hr/admin/documents/actions.ts:91 requires local-private AND permitsSyntheticScanCallback for manual CLEAN. The policy allows only test/development without Render bindings. Managed AWS or nonlocal CLEAN fails before document, leave evidence, outbox or audit mutation. Administrative negative actions remain terminal blocking decisions. Authenticated managed callback remains the real managed-release path.
3. Employee DB custody: new20261202000100_employee_document_storage_custody/migration.sql adds an independent BEFORE UPDATE trigger protecting bucket/version/ETag/scanRequestedAt with row IS DISTINCT FROM, including NULL transitions. It cannot be bypassed via the older primary-admin hard-delete setting. It does not rewrite records, change existing scan status, invent missing custody, replace a historical migration, or modify existing foreign-key deletion behavior. An unchanged custody tuple permits ordinary scan metadata transitions. No existing row needs to satisfy a new non-null assertion.

## Independent verification
sql-dec2-review-delta-regression passed12 tests across3 PostgreSQL suites. The guarded own fixture was identified by loopback URL, fixed database identity and actual data directory. Execution included managed manual-CLEAN rejection and unchanged PENDING state; all3 storage identity changes rejected during attempted terminal update; live clean metadata/tag mismatches rejected; unsafe managed events accepted without reads; local corrupted bytes denied before successful download audit; tenant isolation; applicant audit rollback and concurrency; and populated69-to72-to77 upgrade.

The populated rehearsal preserves legacy applicant bytes/custody references as PENDING, refuses forged legacy clean certification, preserves old leave transition records, installs zero contact authority grants or retention policies, checks all77 migration checksums against unchanged source, tests legacy writer fencing and restricted runtime sequence grants, and preserves a controlled overflow migration failure. It is synthetic compatibility evidence; it does not establish live lock duration, production-sized performance, live least-privilege grants or authorization to migrate shared databases.

I read the actual pre-fix failure logs: sql-dec2-employee-integrity-reproduction showed both the previously successful custody rewrite and GET200 for corrupt content; sql-dec2-manual-release-reproduction showed the managed manual-CLEAN call resolving unexpectedly. These failures remain preserved. Corrected tests exercise the demonstrated behaviors rather than merely matching source strings. Runtime/prisma/tests working copy was checked against e5b3bb3 and had no further delta at review time.

## Security boundaries and limits
No reviewer source edits, live database operations, cloud/provider calls, deployments, publication, emails, payroll or live deletion. PostgreSQL tests use only explicitly owned isolated synthetic databases/roles. The new migration was not applied to staging or production. Actual hosted69 migrations imply8 pending to reach this77-migration candidate. Operational acceptance still needs exact target authorization, backup/restore freshness, writer isolation, runtime grants, provider configuration, GuardDuty tag protection, IAM cleanup permission, real callback/DLQ/alarm acceptance and authorized deployment. No external professional approval requirement is invented.

Reviewed2026-12-02UTC. Independent reviewer conclusion is bounded to the two identified frozen commits and the controlled checks above.
