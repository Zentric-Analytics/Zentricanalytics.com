# Recruitment workflow verification

The change starts from the verified `dev` tip `4a8774bd0ce96accce226fc834a7edf611cd5b3e`. The implementation and tests end at `dbea27e2b85cef35e346042268926bf72208e485`. All examples below use synthetic records on isolated databases.

[View all browser comparisons](#browser-evidence) · [Review the database changes](#database-and-compatibility) · [Check the test results](#verification-results)

## What changed

### 1. Careers and vacancy details

The card linked straight to the application form. Its abbreviated query omitted the full responsibilities, qualifications and required documents. The new **View Vacancy** link opens `/careers/[slug]`. Both the page and its metadata use the same organization and public visibility conditions as the cards. Private, foreign and unpublished records return 404. The server checks eligibility to apply separately, so a publicly listed closed vacancy remains readable with no active application link.

The desktop layout puts the role description and qualifications beside an overview and document list. Narrower screens stack the two sections. The page shows available openings, applicable dates in UTC and pay only when disclosure is enabled. **Apply for this role** preserves the selected vacancy. A shared deadline formatter also avoids the server and browser rendering different dates.

Primary files include [the detail route](../../src/app/careers/%5Bslug%5D/page.tsx), [public vacancy selection](../../src/app/careers/public-vacancy.ts), [Careers](../../src/app/careers/page.tsx) and [Apply](../../src/app/apply/page.tsx).

### 2. Private Stage 3 drafts

The old form submitted its fields directly to the published metadata. The new editor saves an internal working copy, shows a read-only summary, then allows **Edit Draft** or **Release to Candidate**. Authorized administrators can inspect a draft without an additional approval step. Existing assignment and organization checks still control writes. Saving, editing and cancelling leave published content and email unchanged.

Release locks the application, rechecks access and response requirements, and verifies the published revision, draft version and validated content. It reads the saved values from the database. A stale tab or repeat release cannot substitute different form values or create a second notice. HR cannot request a correction when there is neither a release nor a response to correct. Existing waiver decisions remain subject to screening checks.

See [the editor](../../src/app/admin/applications/%5Bid%5D/Stage3InstructionForm.tsx), [draft and release service](../../src/lib/hr/recruitment/stage3-instructions.ts), [review page](../../src/app/admin/applications/%5Bid%5D/RecruitmentDetail.tsx) and [workflow](../../src/lib/workflow.ts).

### 3. Field feedback across Stages 1–8

Forms combined native browser checks, redirects, generic action errors and partial field validation. They could discard selections on a failed action or leave errors in a collapsed section. The shared form now associates errors with active controls, opens affected sections, focuses and scrolls to the first invalid field, and removes errors as fields become valid. Client checks complement validation in the server actions. The action determines whether conditional inputs such as a correction reason, expiry date, assessment score or declaration are required. Optional fields can remain blank.

A rejected file gets specific feedback. The portal preserves usable selections when the browser permits it. A rejected Stage 1 CV is cleared for replacement while text, choices and declarations remain. HR can locate all unchecked Stage 8 declarations without enabling final approval or bypassing independent eligibility checks.

See [the shared form](../../src/components/RecruitmentForm.tsx), [candidate validation](../../src/lib/candidate-validation.ts), [portal form](../../src/app/track/portal/PortalForm.tsx), [candidate actions](../../src/app/track/actions.ts), [HR review validation](../../src/app/admin/applications/%5Bid%5D/StageReviewForm.tsx) and [final checklist](../../src/app/admin/applications/%5Bid%5D/Stage8ChecklistControls.tsx).

### 4. Stage 2 correction and history

Previous submissions already had versions. The review page emphasized the latest record, the decision lacked a reliable link to the exact submission and a candidate-facing instruction, and the portal presented an empty form. The correction action now requires a separate, trimmed 10–1,000 character reason and checks the latest submission under lock. The decision includes reviewer, timestamp, version reference, instructions and separate private notes.

After authentication, the candidate sees the reason and permitted prior entries. ID numbers, signatures and declarations must be supplied again. A candidate may replace a document or explicitly reuse an eligible unchanged one. The server checks ownership, submission, scan and stored version. Missing or unverifiable evidence requires replacement. The latest version is the review target. Historical forms, files, decisions and signatures remain read-only behind existing permissions. Unlinked decisions are listed separately. A rejection closes access to resubmission.

The earlier send ran after the decision committed. A failure at that boundary could leave a committed decision without a durable send request. The correction and its generic Careers email now enter the same transaction. The email omits private notes, correction text, identity data and the application reference. Status in HR distinguishes queueing, provider acceptance, failure and uncertain outcomes. This fixes a reliability gap. The cause of the reported missing inbox message is unresolved. Available logs showed provider acceptance for a correction event, without evidence of final delivery or enough information to match the individual report.

See [submission history](../../src/app/admin/applications/%5Bid%5D/Stage2SubmissionHistory.tsx), [correction retrieval and reuse](../../src/lib/hr/recruitment/stage2-corrections.ts), [Stage 2 form](../../src/app/track/portal/Stage2Form.tsx), [admin actions](../../src/app/admin/applications/actions.ts) and [protected download route](../../src/app/api/admin/applications/%5BapplicationId%5D/uploads/%5BdocumentId%5D/route.ts).

### 5. One notification when Stage 3 is ready

The old approval and release actions each sent a separate message. Interview and assessment creation could also invite the candidate during setup. Stage 2 now records approval immediately and the portal shows that Stage 3 is being prepared. Initial Stage 3 activities remain private until release. Staff invitations and evaluator assignments continue. Independently scheduled earlier shortlist activities and already visible activities keep their existing behavior.

Publication, visibility changes and one email request commit together. A prior Stage 2 approval email record, including an uncertain outcome, selects a Stage 3 availability message to avoid repeating the approval. Subsequent published revisions and later activities have separate notices. The worker verifies the active case, recipient and relevant version. A superseded item is held. Known failures follow the existing bounded retry policy and uncertain sends require reconciliation. Provider failure leaves the released portal content available. Existing recipient preferences and environment safeguards still apply.

See [publication](../../src/lib/hr/recruitment/stage3-publication.ts), [interviews](../../src/lib/hr/recruitment/interviews.ts), [assessments](../../src/lib/hr/recruitment/assessments.ts), [email templates](../../src/lib/email-templates.ts), [dispatch checks and history](../../src/lib/hr/notifications/recruitment-stage-notice.ts), [worker](../../src/lib/hr/notifications/worker.ts) and [portal](../../src/app/track/portal/page.tsx).

## Database and compatibility

Two additive migrations change the [Prisma schema](../../prisma/schema.prisma).

- [Draft storage](../../prisma/migrations/20261215100000_stage3_instruction_draft/migration.sql) adds one private working copy per hiring stage, tied to its stage by a foreign key. Release consumes that working copy and records the revision in the audit log.
- [Activity visibility](../../prisma/migrations/20261215100000_stage3_activity_publication/migration.sql) adds `awaitingStage3Release` to interviews and assessments. Both columns default to false to preserve existing visibility.

Stage 2 reuses submission, document, signature and approval records. Neither migration rewrites candidate history. Apply the migrations through the established release process before running the updated application and worker. This PR does not change deployment configuration.

## Verification results

| Check | Local result |
| --- | --- |
| TypeScript and ESLint | `yarn tsc --noEmit` and `yarn lint` passed with zero lint warnings. |
| Unit, component and regression tests | `yarn test --maxWorkers=3` passed all 2,652 tests in 170 files. |
| PR recruitment test selection | The five files selected by the GitHub workflow passed 99 tests. This is a subset of the unit run. |
| PostgreSQL with Prisma | 69 passed across all 18 PostgreSQL suites. The main group passed 59 tests in 14 files. The journey passed 3, workflow exceptions passed 3, primary admin decisions passed 3 and preserved admin access passed 1. The latter suites ran separately to honor their database and environment checks. |
| Additional isolated mission checks | Four checks passed for database identity, release ledger integrity, concurrent delivery and replay safety. The standalone TypeScript script ran through a temporary ESM entry point. |
| Schema validation | `yarn prisma validate` and `yarn prisma migrate status` passed. All 92 migrations applied on an empty database and the two additions applied over the 90-migration baseline. The difference between migrated databases matched the two changes above. Existing differences between the migration history and Prisma model remained byte-identical to the baseline. |
| Production build | `yarn build` completed, including Prisma generation, compilation and all 60 static pages. |

The [candidate journey](../../tests/integration/recruitment-journey.pg.ts) exercised public intake, OTP tracking, authenticated HR actions and MFA, successive corrections with replaced and reused documents, a separate actual rejection, identity verification, screening, the governed offer, agreement, onboarding, acknowledgements, final eligibility, employee linking, invitation, activation and access revocation. An obsolete test expectation on the baseline was updated to check the specific blocked right-to-work requirement and the refusal to finalize. The production eligibility policy is unchanged.

The [Stage 3 database suite](../../tests/integration/stage3-instructions.pg.ts) covers stale and duplicate releases, private updates, authorization failures, pre-release activity visibility, separate staff alerts, later invitations and changes, legacy email records and uncertain outcomes. The [public vacancy suite](../../tests/integration/public-vacancy.pg.ts) exercises direct route and metadata visibility. [Candidate form](../../tests/recruitment-form-validation.test.tsx) and [HR form](../../tests/admin-recruitment-validation.test.tsx) tests cover field behavior and action-specific requirements.

### Evidence limits

- Database tests used loopback PostgreSQL, synthetic users and controlled mail transport. The journey uses test adapters for Next.js requests, private storage, scanning and delivery. No genuine candidate record or inbox was used.
- Staging was inspected read-only. No staging or production migration, deployment or live delivery trial was performed. Provider-side bounce, suppression and inbox placement remain unverified. The staging database was inaccessible from the test environment. No access controls were changed.
- Chromium checks covered the screens below. Stages 4–7 were covered by automated tests and the database journey. Other browser engines, physical devices and a live scheduled reminder were not exercised.
- With reduced motion enabled, the general Careers **Apply Now** and **Track Application** labels could disappear on the baseline. This separate existing issue is outside the vacancy cards and remains unchanged.

## Browser evidence

The comparisons use the original `dev` revision and the implementation branch. Desktop, tablet and mobile viewports were 1440 × 1000, 820 × 1100 and 390 × 844. The vacancy route was also checked for overflow at 320 px. Some captures show a whole section or a full page. All names, contact details and references shown here are synthetic.

Browser checks included direct access restrictions, closed and open applications, red inline feedback, focus order, replacement uploads, preserved selections, private draft refresh and editing, stale release refusal and a published revision remaining unchanged during later edits. The Stage 8 check found all 19 missing confirmations and kept finalization disabled when eligibility was outstanding.

| Screen | Desktop | Tablet | Mobile |
| --- | --- | --- | --- |
| Public vacancy cards | [Before](screenshots/before-careers-desktop.png) · [After](screenshots/after-careers-desktop.png) | [Before](screenshots/before-careers-tablet.png) · [After](screenshots/after-careers-tablet.png) | [Before](screenshots/before-careers-mobile.png) · [After](screenshots/after-careers-mobile.png) |
| Open vacancy with public pay | [After](screenshots/after-vacancy-desktop.png) | [After](screenshots/after-vacancy-tablet.png) | [After](screenshots/after-vacancy-mobile.png) |
| Closed vacancy with private pay | [After](screenshots/after-closed-desktop.png) | [After](screenshots/after-closed-tablet.png) | [After](screenshots/after-closed-mobile.png) |
| Stage 1 missing fields | [Before](screenshots/before-validation-desktop.png) · [After](screenshots/after-validation-desktop.png) | [Before](screenshots/before-validation-tablet.png) · [After](screenshots/after-validation-tablet.png) | [Before](screenshots/before-validation-mobile.png) · [After](screenshots/after-validation-mobile.png) |
| Stage 1 rejected CV and retained declarations | [After](screenshots/after-cv-error-desktop.png) | [After](screenshots/after-cv-error-tablet.png) | [After](screenshots/after-cv-error-mobile.png) |
| Stage 2 review controls | [Before](screenshots/before-review-desktop.png) · [After](screenshots/after-review-desktop.png) | [Before](screenshots/before-review-tablet.png) · [After](screenshots/after-review-tablet.png) | [Before](screenshots/before-review-mobile.png) · [After](screenshots/after-review-mobile.png) |
| Stage 2 correction in the portal | [Before](screenshots/before-correction-desktop.png) · [After](screenshots/after-correction-desktop.png) | [Before](screenshots/before-correction-tablet.png) · [After](screenshots/after-correction-tablet.png) | [Before](screenshots/before-correction-mobile.png) · [After](screenshots/after-correction-mobile.png) |
| Stage 2 required ID and document fields | [After](screenshots/after-stage2-validation-desktop.png) | [After](screenshots/after-stage2-validation-tablet.png) | [After](screenshots/after-stage2-validation-mobile.png) |
| Stage 2 read-only version history | [After](screenshots/after-history-desktop.png) | [After](screenshots/after-history-tablet.png) | [After](screenshots/after-history-mobile.png) |
| Stage 3 instruction editor | [Before](screenshots/before-stage3-desktop.png) · [After](screenshots/after-stage3-desktop.png) | [Before](screenshots/before-stage3-tablet.png) · [After](screenshots/after-stage3-tablet.png) | [Before](screenshots/before-stage3-mobile.png) · [After](screenshots/after-stage3-mobile.png) |
| Stage 3 saved draft for review | [After](screenshots/after-draft-desktop.png) | [After](screenshots/after-draft-tablet.png) | [After](screenshots/after-draft-mobile.png) |
| Candidate waiting for Stage 3 | [Before](screenshots/before-waiting-desktop.png) · [After](screenshots/after-waiting-desktop.png) | [Before](screenshots/before-waiting-tablet.png) · [After](screenshots/after-waiting-tablet.png) | [Before](screenshots/before-waiting-mobile.png) · [After](screenshots/after-waiting-mobile.png) |
| Published instructions and response form | [After](screenshots/after-released-desktop.png) | [After](screenshots/after-released-tablet.png) | [After](screenshots/after-released-mobile.png) |
| Stage 8 incomplete declarations | [After](screenshots/after-declarations-desktop.png) | [After](screenshots/after-declarations-tablet.png) | [After](screenshots/after-declarations-mobile.png) |

Additional desktop checks show the [missing correction reason](screenshots/after-reason-error-desktop.png) and [invalid Stage 3 draft fields](screenshots/after-stage3-validation-desktop.png).
