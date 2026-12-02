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
