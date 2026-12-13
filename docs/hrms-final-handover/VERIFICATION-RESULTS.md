# Verification evidence

## Exact candidate results

Commit 3092f7865dbf602a2af030072d350102f91794c3 passed the production build, Prisma validation and generated client, TypeScript, ESLint, 2,551 unit tests, 58 PostgreSQL checks, and 27 HTTP assertions. The PostgreSQL tests exercised the recruitment journey, Stage 3, final hiring, admin role authority, private document release and download controls, employee invitation and sessions, and amendment and screening exceptions. The HTTP checks cover retained public and health routes, authenticated redirects, denied internal endpoints, and retired routes. The documentation-only handover leaves these results attributable to the implementation SHA.

- [Sanitized build, regression and migration excerpts](evidence/verification-excerpts.txt)
- [Local HTTP assertions](evidence/http-route-assertions.txt)
- [Migration change paths](evidence/migration-change-paths.txt)

## Synthetic database results

A fresh install applied all 89 migrations. An isolated restore of a populated synthetic backup underwent the account-preserving operational reset and physical purge. It went from 308 tables to 96. Vacancy, application, employee and other operational tables emptied, and one existing synthetic primary account and its exact grant survived. Synthetic credentials were prepared before taking the preservation snapshot to exercise the authentication path. An isolated clone verified password and TOTP login, replay denial, ADMIN session and logout. This does not establish that staging credentials or grants have been verified.

The backup was checksum-verified and restored again in isolation. The pre-reset migration refused a populated department table. The recognized original staging organization checksum was simulated in an isolated ledger. The exact matching pre-drop catalog passed and the final guarded ledger accepted the completed migration. A drifted catalog with an extra column was refused. Earlier source migrations were left unchanged. The catalog comparison of fresh and upgraded schemas found only redundant parentheses in an existing contact retention predicate.

- [Before counts](assets/before-row-counts.tsv) and [after counts](assets/after-row-counts.tsv)
- [Removed catalog objects](assets/removed-objects.tsv) and [added object names](assets/added-objects.tsv)
- [Guarded disposable reset SQL](assets/reset-staging-variant-rehearsal.sql)

## Live staging limits and secure evidence transfer

Live verification is limited to GitHub and Render metadata. Staging PostgreSQL 18 data, migration ledger, credentials, protected roles, storage contents, hosted health, and recoverability are unverified. Use the private access path in [Render staging](RENDER-STAGING.md) to gather that evidence. The expanded read-only SQL was tested with a disposable target substitution, and the original SQL refused the wrong target.

Raw database dumps, private or sensitive provider evidence, unredacted logs, generated dependencies, historical test archives and the redundant Git bundle are excluded from GitHub. The original Cloud review package and recoverable Git bundle remain separate owner-controlled artifacts. If additional evidence is needed, use an owner-approved encrypted direct transfer and check the original SHA-256. Do not put live PostgreSQL dumps, admin identity details, provider keys or exact private object IDs in Git.
