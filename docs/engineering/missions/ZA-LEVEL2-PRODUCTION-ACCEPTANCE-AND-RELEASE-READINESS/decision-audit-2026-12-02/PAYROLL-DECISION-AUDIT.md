# Detailed payroll decision audit

## PAY-01: Employer and registrations

Current: Production: one entity row; registered name, registration number and tax fields unpopulated. This is not proof of missing company registration.

Owner: Q01; Existing corporate and tax registration references, actual employing entity/state.

Codex: Verify documents; bind actual entity without inventing identifiers.

Blockers: B22. Sources: E45

## PAY-02: Population, groups and employee classifications

Current: Both hosted environments have zero pay groups and jurisdiction versions.

Owner: Q03; Actual supported workforce classifications, first periods, residence states and restricted roster reference.

Codex: Build all actual launch cases; no deadline-driven silent exclusions.

Blockers: B23. Sources: E45

## PAY-03: Salary basis and earnings components

Current: Source supports frozen inputs; company salary composition is not established.

Owner: Q05; Existing contracts, basic/housing/transport/allowance definitions.

Codex: Map effective-dated components and legal tax bases with Decimal reconciliation.

Blockers: B24. Sources: E14

## PAY-04: Effective dates and year scope

Current: Nigeria 2026-2035; governed extension without source changes; no global hardcoding.

Owner: Already approved / Q03 for first periods; Only first operational periods and actual entity/group bindings remain.

Codex: Boundary tests before/inside/after range, certification effective-date checks.

Blockers: B23. Sources: E22

## PAY-05: Payment calendar and holidays

Current: Nigeria: Lagos; February 28 every year, including weekends/holidays; other months retain nominal 29 preceding business day. PAYROLL_ADMIN exceptions with separation of duties.

Owner: Already approved; Actual published calendar version for needed periods and designated existing administrators.

Codex: Bind versioned holidays; never invent future variable holidays or shift February.

Blockers: B23. Sources: E20,E21,E22

## PAY-06: Attendance, unpaid leave, joiners and leavers

Current: Some candidate families prove holds; they do not supply complete annualization/proration support.

Owner: Q05/Q06; Existing contract conventions and actual join/leave scenarios.

Codex: Implement source-backed partial-period cases and cross-module integration with locked inputs.

Blockers: B24, B28. Sources: E13,E38

## PAY-07: Overtime and irregular compensation

Current: Overtime quantities, eligibility, rates and caps are company inputs, subject to law.

Owner: Q05; Policy references and approved bonus/allowance facts.

Codex: Implement lawful conventions and test corrections, negative amounts and caps.

Blockers: B24. Sources: E14

## PAY-08: PAYE bands and source authenticity

Current: Current official Gazette copy has section 58/Fourth Schedule; historical matrix cites Eleventh Schedule. .10 bands are accepted engineering decisions, not certified legal correctness.

Owner: No formula question; No repeated owner choice of tax formula.

Codex: Authenticate source/version, preserve old sealed evidence, correct pinpoints in successor and produce independent numeric oracles.

Blockers: B27. Sources: E13,E16,E41; L01,L02

## PAY-09: Reliefs and exemptions

Current: Six evidence-controlled relief types accepted in .10; coverage, eligibility and annual claims still require actual evidence.

Owner: Q04 facts only; Applicable scheme/claim evidence procedures; no individual private amounts in this package.

Codex: Check NTA sections 28/30-32 and guidance; test claimed/unclaimed/invalid evidence cases.

Blockers: B27, B28. Sources: E13,E17; L01,L02

## PAY-10: Benefits in kind

Current: Owner-accepted .10 controls cover benefits; actual values/types are company facts.

Owner: Q05 facts only; Actual owned/hired assets and accommodation arrangements through restricted records.

Codex: Pin current JRB rules and calculate independent cases; no assumed exempt benefits.

Blockers: B24, B27. Sources: E13; L02

## PAY-11: Minimum wage and partial-year PAYE

Current: NGN70,000 enacted wage announcement is insufficient to settle every exemption and partial-year case.

Owner: No invented owner formula; Population/employment facts under Q03/Q04.

Codex: Obtain complete governing text/applicability and resolve supported cases; hold unsupported cases.

Blockers: B28. Sources: E16,E38; L11

## PAY-12: Pension coverage and base

Current: Regulator guidance supports minimum 10% employer / 8% employee, with coverage and base mapping still needed.

Owner: Q04 facts only; Actual eligible workforce, verified RSA/PFA procedures and registration references.

Codex: Check readable Act sections 2-4/11/current instruments; employer liabilities separate from net deductions.

Blockers: B26, B27. Sources: E13; L03,L04

## PAY-13: NHF housing scheme

Current: Current FMBN FAQ says 2.5% gross; old basic-salary assumptions cannot silently govern.

Owner: Q04 facts only; Actual membership/eligibility evidence.

Codex: Resolve enacted base/amendment and applicability before a statutory adapter is certified.

Blockers: B26, B27. Sources: L08

## PAY-14: Health insurance

Current: NHIA sections 31-32 involve applicable state scheme rules; no universal percentage assumed.

Owner: Q04 facts only; Actual employee states and scheme/enrolment references.

Codex: Map applicable state scheme and test employer/employee obligations separately.

Blockers: B26. Sources: L07

## PAY-15: NSITF employee compensation

Current: Regulator charter states minimum 1% monthly payroll; actual governing base/assessment needs verification.

Owner: Q04 facts only; Employer registration and assessment references.

Codex: Map Act/current assessment and employer-only liability; no automatic employee deduction.

Blockers: B26. Sources: L06

## PAY-16: Industrial Training Fund

Current: Act section 6 includes >=5 employees or smaller employers with >=NGN50m turnover; 1% annual payroll.

Owner: Q04 facts only; Company-wide headcount/turnover and applicable contracting facts.

Codex: Determine applicability, period/base and reconciliation; no live remittance.

Blockers: B26. Sources: L05

## PAY-17: Prior-employer/YTD, retro and refunds

Current: Existing hold fixtures do not implement all cases or decide refund/RTA handling.

Owner: Q03/Q05 facts and correction policy; Actual cases, prior-income evidence availability and accountable escalation role.

Codex: Research JRB/RTA treatment, implement deterministic adapters and approved append-only corrections.

Blockers: B28. Sources: E13,E38; L02

## PAY-18: Net pay and reconciliation

Current: Frozen calculations/reconciliation have controlled tests; successor full coverage remains pending.

Owner: Q05 policy for lawful nonstatutory priorities; Applicable deduction priorities and contract limits where discretionary.

Codex: Reconcile earnings, taxable base, tax, employee deductions, employer costs, net pay and residuals with independent values.

Blockers: B29, B30. Sources: E14,E15,E40

## PAY-19: Employee bank destination governance

Current: Private destination and approval safeguards exist; actual operator/verification procedure needs evidence.

Owner: Q02/Q06; Existing account verification and change-approval procedure references; never bank details in report.

Codex: Test masked access, dual-control changes and output integrity using synthetic accounts.

Blockers: B31. Sources: E14,E31

## PAY-20: Payroll approvals and segregation of duties

Current: Owner final authority supersedes unsupported professional-title blockers; technical MFA/permissions/no-self-approval remain.

Owner: Q02; Existing compatible preparer, separate approver and calendar operator user references.

Codex: Prove tenant, MFA, salary permissions, separation and denied self-certification/finalization.

Blockers: B11, B30. Sources: E15,E08

## PAY-21: Audit, frozen versions and historical integrity

Current: 2026.2/.3 historical claims formally superseded by owner correction; original bytes not recovered. Do not reopen the closed exception.

Owner: Already approved; No repeated historical approval.

Codex: Keep sealed history, input/rule hashes, effective dates, immutable audit and successor evidence chain.

Blockers: B30. Sources: E18,E19

## PAY-22: NOT_CERTIFIED successor and runtime integration

Current: Official-use .10 always rejects; .10 appears only in tests and .9 engine is not dispatched by unit9-service.

Owner: Engineering responsibility; Business inputs above; no permission to flip certification flags.

Codex: Implement versioned successor dispatch, independent calculations, adversarial tests and evidence-backed governed certification.

Blockers: B29, B30. Sources: E13,E14,E15,E37,E38

## PAY-23: Payment provider, accounting and statutory filing

Current: Readiness evidence must distinguish internal batches/exports from actual bank settlement or authority acceptance.

Owner: Q01/Q02 for existing contract/workflow facts; Existing provider contracts/output requirements and filing authority references, if applicable.

Codex: Verify synthetic export/ledger/reconciliation contracts. Real payment/filing is outside this audit and not required merely to test software.

Blockers: B31. Sources: E14,E31; L02

## PAY-24: Cross-jurisdiction isolation and global extensibility

Current: Nigeria-only launch; future countries require their own approved policies, years, timezone and holidays.

Owner: Already approved; No new international rollout decision.

Codex: Cross-country negative tests prove Nigerian February/timezone/holidays do not leak; unsupported jurisdictions fail closed.

Blockers: B29, B30. Sources: E20,E21,E22
