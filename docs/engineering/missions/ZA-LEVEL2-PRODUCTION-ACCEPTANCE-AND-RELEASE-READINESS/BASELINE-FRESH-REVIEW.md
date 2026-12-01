# Independent Level 2 baseline review

Reviewed 2026-12-01 by a fresh technical review agent. Read-only repository assessment; this is not qualified human security, legal, privacy or payroll certification.

## Revision and scope

Assessed local HEAD: `89375fc834001dcf7cc0205961ba9bff6561a69a`. Initial `git status --short` was empty. Runtime comparison `git diff --stat e478f78 89375fc8 -- src scripts prisma package.json yarn.lock` was empty. Thus the historical reviewed runtime revision remains applicable to these paths. Remote refresh is handled by the parent reviewer; no current remote or deployed identity is asserted here.

Read repository AGENTS.md, supplied Level 2 brief, prior findings.json, complete prior fresh-source-review.md, independent verification report, file register, selected actual implementation and regression coverage. Existing AGENTS branch restrictions are historical and the new explicit owner mission authorizes safe dev integration; this reviewer performed no branch mutation.

## Original finding checks

| Finding | Current disposition and source proof |
|---|---|
| IV-001 | Correction retained: scripts/hr-restore-target.mjs admits only known query arguments, rejects repeated/routing overrides, normalizes loopback aliases and compares declared identities before connecting. Actual infrastructure isolation is not established by URL parsing. |
| IV-002 | Correction retained: ContactForm.tsx preserves controlled draft and rotates UUID only on explicit new-intent action after definitive failure; contact-enquiry.ts uniquely claims before sending and does not replay prior uncertain receipts. |
| IV-003 | Correction retained: supervisor revocation in admin/assignments/actions.ts:115–120 reads effective assignment in Serializable transaction rather than ACTIVE-only predicate. This does not fix the separate employee-assignment issue below. |
| IV-004 | Correction retained: permissions/authorize.ts checks employee organization before self/supervisor authority, scopes target and filters role/permission tenant. |
| IV-005 | Correction retained: employee/leave/actions.ts:168 onward performs canonical transition, legacy update and audit in one Serializable transaction with bounded retry and mismatch refusal. |
| IV-006 | Correction retained: private-upload-validation.ts delegates DOCX to bounded structural admission in docx-admission.ts. This does not constitute malware scanning. |
| IV-007 | Correction retained: hr-recruitment-release.mjs validates separate runtime/migration binding, denied legacy login, no legacy sessions and effective counter privileges before pending brownfield cutover. Actual writer inventory and maintenance execution remain operator evidence. |
| IV-008 | Correction retained: same release guard compares normalized suffix decimal text by length/collation, avoiding unsafe BIGINT conversion, and refuses exhausted counters. Published migration remains unchanged. |
| NR-001 | Correction retained: audit serializer handles valid Date before object traversal; audit-boundary regressions passed in full suite. No historical audits rewritten. |
| NR-002 | Correction retained: Node-launched server and bounded worker result summarizer distinguish failed/blocked/idle/business outcomes; launcher/result regressions passed. No workers activated. |
| NR-003 | Pinned dependency corrections remain in package/lock and runtime content is unchanged. Historical zero-advisory audit was read as historical evidence, not a fresh registry audit. Current advisory status is not independently established. |
| NR-004 | Run-constructor jurisdiction-version/pay-group binding remains in unit9-service.ts; governed calendar controls remain. Actual PostgreSQL negative case was historical evidence, not independently rerun here. |

## Register completeness

Independently parsed file-changes.json and compared paths to `git diff --name-only 7f52675a54302768fc45b737a58f39651a3ae03e 89375fc834001dcf7cc0205961ba9bff6561a69a`: exactly 190 changed paths and 190 records, zero missing/extraneous paths. Every record has exactly 22 fields. This proves inventory coverage and field presence, not the truth/completeness of every prose field or fresh execution of every linked historical test.

## New source finding L2-BR-001 — future employee transfer invalidates effective occupancy/end workflow

Severity: medium. Confidence: high for source behavior; database/browser reproduction still required before final remediation acceptance. Scope: G1/G2, assignments/organization.

Proof: `src/app/hr/admin/assignments/actions.ts:29` sets the previous employee assignment status ENDED immediately when scheduling a successor with a future effectiveFrom (input permits future dates). The previous row retains its future effectiveTo. `endEmployeeAssignmentAction` at line 44 selects only status ACTIVE, so an authorized attempt to end that still-effective previous interval before the scheduled transfer fails. Unlike the corrected supervisor revocation, this writer has no effective-interval predicate.

Related concrete occupancy defect: the create capacity aggregate at line 24 and `src/lib/hr/organization/position-commands.ts` reconcilePositionOccupancy select only ACTIVE. A future transfer from occupied position A to B immediately removes A's still-effective occupant from A's capacity/lifecycle reconciliation, while the future B assignment is counted now because no effectiveFrom<=now predicate is used. A can be represented OPEN prematurely and B occupied prematurely. These are direct query/write consequences; no production occurrence or financial impact is alleged.

Reproduction to execute in controlled fixture: create A/B positions and an employee occupying A; schedule transfer to B next month; inspect A/B lifecycle today; attempt ending original A assignment tomorrow. Expected current occupancy remains A until cutover and authorized current ending succeeds with coherent successor handling. Actual source predicates omit A and count B, then reject original row's end. Also test another employee occupying A before cutover, concurrent transfer, capacity/FTE, future cancellation and historical preservation.

Recommended correction: define employee assignment effective interval semantics consistently across readers/writers; preserve history and scheduled successor, check capacity over applicable overlapping intervals, re-read transition prerequisites within transaction, and add actual action/database regression coverage. Do not silently rewrite historical rows. This is an adjacent preexisting defect, not evidence that IV-003 regressed.

## Independently executed checks

Executed only existing stripped-environment runner, from parent workspace:

`node remediation/ZA-PRODUCTION-REMEDIATION-AND-FINALIZATION/run.cjs level2-independent-baseline node_modules/vitest/vitest.mjs run`

Result: exit 0; **207 files / 3,299 tests passed**, duration 10.73 seconds. New evidence retained outside repository in `remediation/ZA-PRODUCTION-REMEDIATION-AND-FINALIZATION/level2-independent-baseline.log`. No old test log overwritten. The suite's passing result does not cover the new assignment scenario adequately.

Executed read-only Git identity/status/diff checks and independent register comparison. `git diff --check 7f52675... 89375fc...` returned exit 1. In addition to previously documented six EOF blank lines, final documentation/evidence adds an EOF blank line in D-TWENTY-TWO-REQUIREMENTS.md:180 and three ANSI build-log trailing whitespace lines (11–13). Cosmetic only; historical evidence must remain intact, and this check must not be reported as passing.

## Evidence reconciliation and limits

Department creation source follow-up: page.tsx sends code/name/description matching departmentInput; code requires 2–32 alphanumeric/underscore/hyphen characters, name 2–120, optional description up to 500. createDepartmentAction checks department.manage and writes tenant-bound department plus audit atomically. No missing form field or valid-input schema mismatch confirmed. Invalid/duplicate errors are thrown without local action-state feedback; actual user symptom and browser error behavior require the parent's controlled reproduction. Team creation omits description but its schema permits undefined. Department/team archive predicates also use ACTIVE-only employee assignment selection, so the new effective-interval issue warrants adjacent archive regression checks.

Prior fresh review correctly identifies e478f78 as runtime revision; final documentation-bearing HEAD differs but runtime comparison is empty. The 190-path register is exact. The old six-whitespace finding applies to the old runtime review scope; the complete final-commit diff has additional documentation/log diagnostics. No substantive contradictory source claim confirmed in the reviewed original correction descriptions.

The prior reported 32 PostgreSQL tests, 10 legacy SQL checks, 12 guarded harness tests, 75 migration replay and 287-table restore remain historical evidence, not this reviewer's fresh results. No TypeScript, lint, production build, browser, PostgreSQL/migration/restore rehearsal or registry audit independently executed here. No PDF rendering/extraction performed by this agent. Parent review is responsible for the authoritative PDF and actual branch/deployment/CI reconciliation.

No cloud/shared data, provider, messaging, payroll, migration, deletion or activation operations performed. Real scanner/quarantine/storage contracts, backup custody/recovery targets, runtime grants/network, holiday approval/provenance/year configuration, privacy jurisdiction/retention qualification, actual inbox authentication/placement, operational module UAT and release approvals remain separate acceptance evidence. These gaps are not themselves newly proven software defects. Level 2B/2C cannot be certified from this offline review.
