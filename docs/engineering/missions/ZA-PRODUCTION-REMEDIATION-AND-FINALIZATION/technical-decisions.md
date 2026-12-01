# Technical decisions — remediation

Recorded before material implementation. These are engineering decisions within the owner's mission authorization, not approval for live operations.

## TD-001 — IV-001 / B2: default-deny restore connection declarations

Prisma's PostgreSQL socket `host` query overrides the nominal URI host. See [Prisma v6 connection documentation](https://docs.prisma.io/docs/orm/v6/overview/databases/postgresql). Reject socket/host overrides, unknown query keys, repeated keys, malformed encoding, fragments and ambiguous host/database declarations. Admit a reviewed set of non-routing TLS/schema/pool arguments. Normalize known local loopback aliases and DNS trailing dots for comparison, and compare host/port/database without credentials or schema. Different schemas/users are not different databases. Keep generic diagnostics and guard before client construction. Alternative socket support was rejected because it requires filesystem/server identity attestation beyond this declared-URL guard. Tests must cover known-equivalent declarations, overrides, duplicates, malformed and valid independent targets. URL comparison still does not prove infrastructure separation or DNS identity.

## TD-003 — IV-003 / G1: revoke effective authority inside one transaction

Use the same effective-date predicate as authorization, including an ENDED row whose effectiveTo remains in the future. Read and end that exact scoped assignment inside a Serializable transaction. Preserve previous end boundary in audit, end authority now, and leave separately scheduled replacement rows unchanged. Revocation of a currently effective assignment does not authorize cancelling all future appointments. A future-only row has no current authority and should receive a clear refusal from this immediate-revocation action. Existing history is not deleted. Tests must exercise actual sessions/actions/PostgreSQL, immediate access denial, replacement cutover, concurrent revoke/reassign and cross-tenant denial. A transaction conflict is a failed operation requiring reload; it must never report success while authority remains.

## TD-004 — IV-004 / G1: bind employee-derived authority to tenant

Derive self/supervisor authority only from a linked employee in the user's organization, matching session filtering. Legitimate employee.read_all permission remains independently tenant-scoped; a malformed link must not manufacture self/supervisor authority. No current production helper caller was found in the previous review; do not claim a public exploit. Test actual malformed and legitimate links in PostgreSQL.

## TD-005 — IV-005 / G1: atomic, repeat-safe withdrawal

Read request and latest canonical version, append canonical transition/audit, update legacy status/audit and release any legacy reservation inside one Serializable transaction. Pass the transaction into transitionUnit5Request; bound retries to P2034 conflicts only. A repeated consistently withdrawn request is a no-op. A historical canonical/legacy mismatch must fail with reconciliation guidance, not silently repair history. Competing approval must result in one coherent outcome. Downstream audit failure must roll back every representation. Keep governed approval rules and existing no-submission-reservation model; no new balance rule or outbox behavior invented.

## TD-009 — NR-001: retain valid audit date values

The new PostgreSQL revocation test observed effectiveTo stored as {}. appendHrAudit recursively enumerates Date objects, which have no enumerable fields. This preexisting defect affects date provenance beyond the new revocation audit. Serialize valid Date instances to UTC ISO strings before recursively handling ordinary objects; reject invalid dates. Preserve sensitive-key redaction before traversing children. Do not rewrite old audit rows or change the explicit audit-column allowlist. Verify nested dates/arrays, invalid dates and redaction, plus the actual PostgreSQL prior-end-boundary assertion.

## TD-002 — IV-002 / C2: explicit new contact intent after definitive nonacceptance

Keep the existing receipt service's at-most-once contract for each request UUID. A FAILED or HELD receipt permits an explicitly user-initiated new attempt with a new UUID; never automatically rotate after send, error, field edit, timeout, DISPATCHING or UNCERTAIN. The server returns a recovery disposition bound to the submitted UUID. The controlled form preserves its draft and presents an accessible “Start a new attempt” button only for definitive nonacceptance, then enables Send. Uncertain/dispatching states display a no-repeat explanation and provide no new-attempt action. Validation/rate-limit/configuration failure before receipt creation can retain the same intent. Unknown exceptions are treated conservatively as reconciliation, because the claim may already exist. Keep encrypted payload, durable claim-before-provider and unique-ID race protection. Verify fresh FAILED-to-new-intent success, unchanged old failure, edited draft, concurrent duplicate new ID, and uncertain no-replay in real PostgreSQL plus browser sampling with synthetic console-only configuration.
