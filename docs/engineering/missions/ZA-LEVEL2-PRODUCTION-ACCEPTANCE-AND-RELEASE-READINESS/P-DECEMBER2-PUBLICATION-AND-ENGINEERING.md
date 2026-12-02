# December 2 continuation: publication and verified engineering

## Owner outcome
Exact original history is safely published through 56324e713c097a1586b062b3a9bc97a95f41aa24 on the authorized feature branch and dev. No reconstructed commits, reset, force push, new branch or main change. Final correction runtime is e5b3bb3a573880a33d3a1e962454a84b93fc2b09; final receipts identify subsequent documentation revisions. Main remains b984207bd656d03f38b88f91b9026d76da82d450. Production acceptance remains closed.

## Connectivity evidence
Git HTTPS fetch/push, authenticated gh, GitHub API/connector reads and TLS1.3 succeeded on December 2 without changing credentials, proxy or TLS settings. Yesterday's failure could not be reproduced: its root cause remains unconfirmed. Browser sign-in did not provide terminal credentials; terminal credentials already existed. DNS observations are dated evidence, not proof of a particular repaired fault. Native Git recovered, so no API substitute history was published.

Before publication: checked 13-ahead/0-behind ancestry, fsck, source/tree equality, remote heads, protections/workflows/hooks and both Render workspaces. No workflows/hooks/rulesets were returned; dev web/cron auto-deploy and previews were off. Feature then dev were normal fast-forwards. Remote tree a90afc6f63f3f2e46f2791f179ca72aedc619431 matched local 56324e7. Main unchanged. Stage/prod deployments remained a2c1b1a0cac5c4cb12d008381e6c97a8e2260e57 / b984207bd656d03f38b88f91b9026d76da82d450. Later publication requires refreshed checks, not permanent reliance on these observations.

## Demonstrated defects and corrections
1. Pending upload HEAD conflicts with a proposed tag-based deny-on-unclean bucket policy. A corrected synthetic reproduction reached provider read denial. The adapter now checks actual bytes against SHA256, supplies the S3 checksum and requires matching acknowledgement, immutable version and ETag. Applicant, employee-document and leave-evidence callers verify that receipt without reading pending AWS objects. Compatible/local stores retain metadata verification. A receipt never certifies CLEAN.
2. Managed unsafe callbacks no longer require HEAD. Authenticated exact stored/event custody remains mandatory; negative results only block access. CLEAN requires exact live version/ETag/size/checksum and GuardDuty NO_THREATS_FOUND. Atomic audit, idempotence, conflict and concurrency controls remain.
3. Shared AWS metadata/deletion operations reject absent, whitespace and literal-null versions before SDK calls. Cleanup only targets a known exact version and remains best effort; unresolved objects require governed reconciliation.
4. Older employee download integrity defect reproduced: corrupted synthetic bytes returned 200. Final route hashes bytes and checks length against immutable custody before success audit or response, returning 423 on mismatch.
5. Older employee trigger omitted later-added bucket/version/ETag fields. A controlled old-state CLEAN transition rewrote a bucket. New append-only migration 20261202000100 adds a NULL-safe custody trigger for those fields and scanRequestedAt. Historical SQL/rows unchanged; only the local fixture migrated.
6. Older manual action allowed document.update to certify managed CLEAN and satisfy leave evidence without provider proof. Controlled reproduction confirmed it. Manual CLEAN now requires explicitly isolated development/test local-private fixtures. Managed release uses the authenticated scanner. Authorized negative administrative decisions remain blocking.

## Verification
Final parent runs: 3,371 offline tests across 214 files; 95 PostgreSQL tests across 16 files; TypeScript; ESLint; separate production build with actual dotenv/provider credentials excluded. Separate reviews of 59fda75 and final e5b3bb3 found no actionable defect in the examined changes. Reviewer independently ran 69 targeted offline tests, 11 initial PG tests and 12 final PG tests including the populated upgrade. These counts describe separate executions, not additional unique test totals.

Populated 69-to-72-to-77 rehearsal preserves historical references, counters, leave ambiguity and legacy applicant custody; verifies all 77 SQL checksums; proves writer fencing/runtime sequence grants; leaves contact policies/authority grants empty. This does not prove production-sized locks/load or live rollout. Recovery evidence states its exact local scope.

## Failure accountability
First pending-read test had mock-binding recursion; corrected test reproduced provider read denial before caller correction. Preserved failures include old-state integrity/custody/manual-bypass assertions, reviewer standalone transpilation setup, reviewer custody proof encountering the already-applied local fix, command paths/globs, CUA formatting expression and an unquoted local Git tree query. None is relabeled as a passing production check. An oversized documentation shell command was rejected before execution; writing smaller files through the file-edit tool avoided that command limitation. The network baseline parser misread config origins containing spaces; an HTTPS probe of ssh.github.com is not an SSH protocol test.

## Scope
No main modification, deployment, shared migration, live permission/configuration change, paid scan/upload, real email, payroll, bank action or live deletion. Pre-existing scheduled operations were not started or stopped by this mission. Current gates and concrete proposed operations are Q/R/T; earlier A-O bodies are dated history.

## Stronger recovery proof
A fresh local 77-migration dump restored all 287 tables with matching row counts and content hashes. Trigger definitions matched. Exact constraint text initially differed in two same-operator AND groupings after PostgreSQL reparse; final verifier accepts only those two named exact prefix transformations, with full before/after definitions preserved. Other differences still fail. This is logical equivalence, not a claim of byte-identical definitions. No role grants, provider PITR or private object restore proven. Earlier failed comparison attempts and final scoped result are preserved.

An additional read-only comparison of the existing restored fixture matched SHA256 fingerprints of all 209 public function definitions, including trigger bodies. Canonical row MD5 fingerprints detect accidental content differences, not malicious-collision resistance. Initial documentation lint reported 11 style errors in exact archived execution scripts. These historical scripts are preserved byte-for-byte as .cjs.txt evidence rather than presented as current executable application code; application lint is rerun.

The consolidated PDF renders and embeds the final post-publication receipt: exact feature/dev/main commit IDs, remote tree and unchanged deployment observations. Final artifact hashes are recorded after assembly outside Git to avoid self-referential hashes.
