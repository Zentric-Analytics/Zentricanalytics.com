# Personal-data processing inventory

Source-backed inventory of all schema scalar/enum/JSON fields, form/API surfaces and provider pathways. Does not inspect personal record values or establish actual collection volumes. Dynamic JSON must be purpose-limited in operations; this is not legal registration certification.

Coverage: {"models":286,"fields":3675,"inputSurfaces":151,"apiRoutes":38}. Every Prisma model is assigned a category; the JSON appendix lists every persisted scalar/enum/JSON field and source references, input surfaces and API methods. Relations are represented by stored scalar IDs and model links. Source-only coverage does not prove every optional field is used in live operations.

## CONTACT: Contact enquiries and privacy operations

Data: Names, business email, company, role/service interest and free text; encrypted message envelope; routing, delivery state, lifecycle, holds and authority decisions.

Purpose: Answer website enquiries; govern purpose completion, access and lawful retention.

Pathways: src/app/contact/actions.ts; src/lib/contact-enquiry.ts; src/lib/contact-crypto.ts; src/lib/contact-governance.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: AES-256-GCM contact keyring; validated Reply-To; explicit authorized routing; MFA-bound expiring authority grants, tenant scope, independent hold-release/manual-deletion decisions, audited payload redaction.

Retention: Nigeria: approved Lagos purpose-completion anchor; six calendar months where GAID49(3) applies and no superseding legal rule; documented justified exceptions/holds.30-day active reviews. No live deletion activation or blanket12month rule.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## RECRUITMENT: Applicants, recruitment, onboarding and references

Data: Legal/preferred names, phones/email, addresses/LGA/state/nationality/right-to-work, gender, experience/education/skills, portfolio, salary expectation, availability, referee contacts/relationship/contact permission, ID type/number/expiry and images, signatures, assessments/interviews/scorecards/notes, offers/contracts, bank/payroll declarations; JSON stage payloads may contain third-party data.

Purpose: Recruit, assess qualifications and availability, make reviewed employment decisions, onboard selected employees.

Pathways: src/lib/hiring.ts; src/lib/stage1-fields.ts; src/app/apply/actions.ts; src/app/track/actions.ts; src/lib/hr/recruitment/stage-access.ts; src/lib/hr/recruitment/record-retention.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Session-bound candidate stage writes; role/team/tenant-scoped HR review; sensitive-stage restriction; structural file validation; new managed applicant quarantine and version-bound scan evidence. Stage submission JSON and ordinary applicant columns are NOT field-encrypted.

Retention: Recoverable application deletion exists, not expiry erasure. Employee-linked history protected. No universal approved candidate/ID/reference retention duration established; purpose/legal-obligation-specific schedule required before purge.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## AUTH: HR identity, authentication and access

Data: Work/personal email, identity links, password hashes, MFA secret envelopes, hashed sessions/reset/invitation tokens, login outcome and timestamps, IP/device signals, role/delegation assignments.

Purpose: Authenticate internal staff, provision accounts, enforce least privilege, detect abuse and audit access.

Pathways: src/lib/hr/auth/crypto.ts; src/lib/hr/auth/session.ts; src/lib/hr/auth/invitations.ts; src/lib/hr/auth/password-reset.ts; src/lib/hr/permissions/authorize.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Bcrypt password hashes, opaque-token hashes, AES-GCM credential envelopes, scoped sessions, MFA/permission checks; no readable password stored.

Retention: Token/session expiries are technical validity controls, not full personal-data erasure schedules. Security-log retention and key lifecycle must be evidenced.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## PAYROLL: Payroll, tax, pension, bank destinations and accounting

Data: Salary and deductions, earnings/bonus/tax/pension profiles and identifiers, bank name/account holder/account number, destination versions, statutory applicability/relief/benefit evidence, prior employer YTD, payslips/payment instructions/batches/export and journal records; approver identities and risk/certification evidence.

Purpose: Calculate authorized Nigerian payroll, prepare reviewed payment/filing records and preserve accounting/regulatory evidence.

Pathways: src/lib/hr/payroll/unit9-service.ts; src/lib/hr/payroll/unit9-financial-service.ts; src/lib/hr/payroll/unit9-evidence-service.ts; src/lib/hr/payroll/calendar-governance.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Encrypted destination account/name fields; immutable evidence versions, anti-self-approval, MFA and role/tenant controls, rule certification gates, reference-only notifications. Not all payroll amounts/snapshots are field-encrypted.

Retention: Versioned category-specific payroll retention policy models exist. No blanket contact period applies. Actual applicable tax/employment record period and immutable holds require owner-backed statutory mapping. No actual payroll execution.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## COMPENSATION: Compensation, rewards and career-sensitive pay decisions

Data: Pay bands/market comparisons, employee compensation history, bonus awards, recommendations, statements, exceptions, budgets and approval reasons.

Purpose: Govern fair internal compensation, budget and approved payroll handoff.

Pathways: src/lib/hr/compensation/commands.ts; src/lib/hr/compensation/domain.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Organization/role visibility, versioned approval and immutable history; payroll handoff bounded by certification. Plain structured salary data remains sensitive.

Retention: No universal verified duration; bind to employment/payroll/legal schedule and holds; preserve historical record integrity.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## PERFORMANCE: Performance, feedback, development and promotion

Data: Goals, accomplishments, feedback about employees/colleagues, review narratives/ratings, manager check-ins, calibration access/decisions, career interests/development actions and promotion rationale.

Purpose: Internal workforce performance and career development, with controlled review decisions.

Pathways: src/lib/hr/performance/commands.ts; src/lib/hr/performance/domain.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Scoped role/self/manager access and calibration grants; versioned submissions/decisions; no assumption these free-text narratives are anonymous or field-encrypted.

Retention: No documented universal retention duration. Employment purpose, appeal and legal-claim needs must be mapped before erasure.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## TIME_LEAVE: Attendance, time, work schedules, leave and health-related evidence

Data: Working dates/hours, timesheets, assignment and supervisor links, absence reasons, leave balances/requests/delegation, long absence and supporting evidence which can reveal health data.

Purpose: Administer time, absence entitlement, staffing and payroll inputs.

Pathways: src/lib/hr/time/commands.ts; src/lib/hr/time/domain.ts; src/lib/hr/leave/unit5-operations.ts; src/lib/hr/leave/unit5-workflow.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Effective assignment and tenant checks, supervisor/HR permissions, immutable ledgers and versioned requests; document evidence scanning. Health information may be sensitive and must be minimized.

Retention: Entitlement ledger validity differs from personal-data retention. Applicable leave/payroll/legal schedule required; no contact-policy reuse.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## DOCUMENTS_ASSETS: Employee documents and asset custody

Data: Private employee identity/tax/bank/HR files and metadata/checksums, scan results and download access logs; assigned equipment, asset serial/custody/return/loss history.

Purpose: Maintain approved employment evidence, secure downloads and company equipment accountability.

Pathways: src/lib/hr/storage/index.ts; src/lib/hr/documents/malware-scanner.ts; src/app/api/hr/documents/versions/[id]/route.ts; src/app/hr/admin/assets/actions.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Private versioned S3 storage, scan-release invariants, per-user download authorization/audit and SHA256 verification; serialized asset custody.

Retention: Document category-specific employment/legal schedule not yet accepted operationally; immutable audit/history not a permanent-retention exemption. Backup copies separately governed.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## WORKFORCE: Employee master, identifiers, family contacts and employment lifecycle

Data: Names/DOB/contact, address, emergency contact relatives, NIN/other identifiers, bank/tax/pension profiles, employment dates/status, legal entity/assignment/supervisor, probation/discipline/separation notes, provisioning drafts and profile change requests.

Purpose: Operate internal employment, identification where legitimate, emergency response, assignment and authorized lifecycle changes.

Pathways: src/lib/hr/employees/finalize-provisioning.ts; src/lib/hr/workforce/profile-change-commands.ts; src/lib/hr/core/effective-display.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Identifier/bank/tax/pension encrypted fields where coded; profile protected values encrypted; tenant/role/effective-date and transactional history controls. Ordinary names/contacts/drafts may remain readable structured JSON; no blanket encryption assertion.

Retention: Purpose- and record-category-specific employment/statutory schedule required. Retain active operational records with review; do not infer indefinite retention from immutable history.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## NOTIFICATIONS: Email delivery and communication metadata

Data: Recipient email/names, transactional template payloads, invite/reset credential envelopes, message IDs, delivery attempts/outcomes, uncertain delivery and failure reason.

Purpose: Deliver authorized account, HR, recruitment and contact communications reliably.

Pathways: src/lib/email.ts; src/lib/hr/notifications/outbox.ts; src/lib/hr/notifications/worker.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Outbox idempotency/leases, encrypted credential payloads, bounded retries and uncertainty safeguards; no real send authorized by this mission.

Retention: Outbox expiry/staleness is not complete mailbox/provider retention. Provider/mailbox copies and delivery telemetry need a contractual retention schedule.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## AUDIT_SECURITY: Audit, rate-limit and operational evidence

Data: Actor/user/email references, entity links, timestamps, IP hashes or addresses/user-agent where recorded, reasons, prior/new values, correlation and delivery/job evidence. Audit JSON can indirectly identify people.

Purpose: Security, accountability, fraud/conflict diagnosis and controlled operations.

Pathways: src/lib/hr/audit/index.ts; src/lib/security.ts; src/lib/rate-limit.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Scoped permissions, immutable audit triggers and hashes; avoid raw sensitive payloads in logs. Pseudonymous IDs are not automatically anonymous.

Retention: Necessary non-personal tombstones only after erasure where possible; security/legal audit schedule and backup expiry need explicit evidence.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## CONFIGURATION: Organization, locations, legal entities and linked policy configuration

Data: Organization/contact/location/manager/approver references, policy authors and effective/version metadata; many rows are configuration but author IDs and free text can still be personal data.

Purpose: Define internal legal-entity and policy context, support reliable scoped operations.

Pathways: prisma/schema.prisma; src/lib/hr/permissions/catalog.ts. Per-model actual source-reference lists appear in the JSON appendix.

Controls: Organization isolation, author/version audit, controlled configuration; no external commercial tenant activation.

Retention: Review configuration metadata alongside associated HR records; no claim every config row is personal or exempt from retention.

Legal basis: Determine per processing purpose under NDPA25; employee/applicant consent is not assumed to cover every employment purpose. Sensitive categories and third-party references require specific assessment.

## Providers and location

Render application/PostgreSQL services observed in Oregon; AWS document and database archive buckets observed in Ohio. AWS GuardDuty and EventBridge scan metadata/callback delivery; Resend and company inboxes handle permitted email payloads when separately activated. GitHub receives repository source/evidence only; no personal records or secrets are included in this inventory. Local isolated fixtures use synthetic data only. Provider agreements/subprocessors, mail data region, cloud backup contents/access evidence and transfer instruments remain unverified.

## Remaining operational facts

- No confirmed NDPC registration certificate or full six-month data-subject count, including applicants, referees, emergency contacts and enquiries.
- No assumption internal HRMS exempts the company from designation; actual business sectors/client services remain relevant beyond this HRMS.
- Cross-border transfer basis/adequacy evidence and processor agreements required for actual US hosting; no automatic domestic-only-storage rule inferred.
- Actual collection minimization, lawful NIN need, notices, subject-rights workflow, DPIA applicability and third-party contact notices need owner decisions backed by processing facts.
- Most non-encrypted scalar/JSON fields rely on infrastructure encryption/access control, not application field encryption.
- No blanket retention duration established across HR/payroll/recruitment/security backups. No automated erasure enabled.
