> Current owner-continuation amendment (December 1, 2026): K/L/M/N and the latest delivery receipt supersede earlier pending-provider, contact-timezone and connectivity statements below. Applicant source is a99cc5ab268efdf555e93b5a141e1a5fa89b45e5;3361 offline/94 isolated PG, types/lint/Next build passed. Earlier counts/source identities remain historical evidence, not the latest candidate. No live rollout is authorized.

# B. Complete engineering report

The baseline was 89375fc834001dcf7cc0205961ba9bff6561a69a on feature/hrms-email-queue-safety. The repository began clean. The original report was verified in Downloads, its first 43 narrative pages studied, and the underlying source-controlled records inspected. A separate baseline reviewer verified the 190-path historical register, the prior IV-001 through IV-008 and NR-001 through NR-004 corrections, and independently reran 3,299 offline tests. Historical SQL and evidence were preserved.

## Corrections and root causes

L2-BR-001: Scheduled replacement immediately changes a prior row's stored status to ENDED, although its authority and occupancy continue until effectiveTo. Status-only reads freed capacity early and blocked valid end operations. Assignment writes now use serializable tenant-bound transactions, half-open intervals and boundary-aware capacity checks. Occupancy and archive checks include effective preclosed and future reserved rows.

L2-BR-002: Expected department validation/duplicate errors escaped the page action. A stateful form now returns known field errors, preserves controlled input, focuses feedback and only resets after success. Authentication failures and unexpected persistence/audit failures continue to propagate. Atomic department/audit writes are retained.

L2-BR-003: The affected typescript-estree minimatch resolution was 11.0.1. It is now 11.0.7. The registry rated the advisory high; the maintainer rated it moderate. That discrepancy is retained, with no claimed public exploit. Installation used --ignore-scripts. The post-patch registry audit reported zero findings; that is a dated audit, not a permanent guarantee. Primary advisory: https://github.com/isaacs/minimatch/security/advisories/GHSA-cf2h-pxjq-68xw.

L2-BR-004: Host-local formatting shifted stored UTC date inputs by a day, and profile/directory readers selected scheduled successors or expired history. Explicit UTC labels and effective-current selection correct both without changing stored dates or payroll timezone policy.

L2-BR-005: NaN retention and future restore dates passed backup declarations. Strict environment, integer and nonfuture evidence checks now fail closed. Successful declarations are described as declarations, not proof of provider custody.

L2-BR-006: An authenticated generic callback could release a synthetic S3 version on staging without managed object provenance. Generic callbacks are now limited to explicit local development/test, without Render identity, and to local-private versions. Managed callbacks require provider/account/region configuration and retain exact object version, ETag, checksum and scan-result checks.

L2-BR-007: Existing immutable-custody SQL prevented duplicate receipt rewrites, but a concurrent/repeated request produced an error. A tenant/owner-scoped conditional update now makes an already recorded active receipt a no-op and audits only the winning write. No duplicate-custody exploit was demonstrated.

L2-BR-008: Hiring-team deactivation and its audit were separate writes. An injected audit failure left the team inactive. Both operations now share one transaction and retain optimistic version checks.

L2-BR-009: Related supervisor, reporting, leave, attendance and performance readers duplicated ACTIVE-only predicates. Fifteen consumers now use the existing effective-assignment contract. Real PG tests cover supervisor end boundaries, current-placement exports, clock replay and foreign/expired denial.

L2-BR-010: Rehire ignored preclosed future reservations and actually overbooked a synthetic position. Provisioning, pre-hire conversion, accepted-offer reconciliation, rehire and workforce changes now share reservation-aware headcount/FTE checks. Finite workforce replacements preserve the existing successor boundary. Writer callers retain serializable transactions.

L2-BR-011: A current-period timesheet attached to the latest future ACTIVE placement. Period-effective selection and transaction-level relationship/assignment checks now prevent that association, reject crossing an assignment boundary and validate dates/integer minutes.

## Evidence and failures

test-evidence.json inventories commands, exit results and log hashes. Completed logs and command metadata are retained under evidence/logs. Before-fix reproductions are not presented as passing checks. Harness failures from incomplete mocks, MFA fixtures, JSX configuration, React projection cycles and obsolete source-string expectations remain recorded with their corrections. A font-loader build failed before a later real production build succeeded; no failed build is reported as successful.

The production build used an isolated source copy, blanked real dotenv values and synthetic configuration. The final 561 runtime files match that build snapshot. Later owner-direction changes add tests and documentation only. The immutable source fingerprint is 220bc8ca4ca09ef431e2bb73edc92fa0e6b3bee12ca3f3f56656b2e299345e7d.

No new migration or Prisma schema change was needed. No old evidence was edited to turn failures into successes. The original independent-review manifest's 186 files were rehashed without mismatch. Its historical whitespace diagnostics remain historical; the current change diff passes whitespace checking.
