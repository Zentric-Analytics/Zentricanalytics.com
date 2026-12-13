# Completed implementation

The verified implementation is commit 3092f7865dbf602a2af030072d350102f91794c3, descended from GitHub dev 9fdaad63cb84dc4c7e0a50d7da40a2bfe20d0e3a. Its eighteen commits remove enterprise source and add a forward-only physical purge. This handover adds documentation and sanitized evidence only.

## Enterprise retirement

Removed active organization charts and headcount, legal entities, units, divisions, departments, enterprise teams, locations, cost centers, job catalogs and positions, payroll, compensation and performance, leave and timekeeping, workforce events, assignment and lifecycle systems, generic workflows, asset management and associated advanced reporting. Retired permissions, worker implementations, scheduled business jobs, service modules, application pages and API handlers were removed from source. No external Render resources were removed in the Cloud assignment. Retained services support recruitment, protected documents, essential employee operations and contact handling.

- [Cumulative source register](assets/source-removal-register.tsv)
- [Removed route source files](assets/removed-route-source-files.txt)
- [Removed default permissions](assets/removed-permissions.txt)
- [Removed Prisma models](assets/removed-prisma-models.txt)
- [Removed PostgreSQL objects](assets/removed-objects.tsv)
- [Retained worker and service operations](assets/RETAINED-OPERATIONS.md)

## Recruitment and employee access

- Vacancies and offers can be created without enterprise Positions or placement configuration. Retained hiring teams and named reviewers govern access per vacancy. Contractual offer terms preserve the mutually accepted start date or exact local time and zone. See [vacancies](../../src/lib/hr/recruitment/vacancies.ts), [offers](../../src/lib/hr/recruitment/offers.ts), and [employment start resolution](../../src/lib/hr/recruitment/employment-start.ts).
- Stage 8 uses a documented case review and allows the current protected primary administrator to decide independently with the required authority and MFA. Previous dual-approval and jurisdiction-policy dependencies were removed. The protected decision respects exact agreement and case evidence. See [final hiring](../../src/lib/hr/recruitment/final-hiring.ts).
- Candidate-to-employee conversion and onboarding use accepted contractual terms, scoped handover and idempotent reconciliation. The retained employee path evaluates explicit readiness rather than enterprise placement. See [prehire](../../src/lib/hr/recruitment/prehire.ts), [employment reconciliation](../../src/lib/hr/recruitment/employment-handover.ts), and [handover](../../src/lib/hr/recruitment/handover.ts).
- Employees establish access by invitation and verified ownership of the designated email, then set a password and enroll MFA. Invitations, protected grants, authentication and sessions remain scoped to the organization. See [invitation flow](../../src/lib/hr/auth/invitations.ts), [employee-account grants](../../src/lib/hr/auth/employee-account-grants.ts), [login](../../src/lib/hr/auth/login.ts), and [sessions](../../src/lib/hr/auth/session.ts).
- Private uploads remain subject to authorization, version and scan controls. If submission commit status cannot be reconciled, the application retains the upload for review to prevent data loss. See [Stage 1 submission](../../src/app/apply/actions.ts) and [retained permissions](../../src/lib/hr/permissions/catalog.ts).

## Database and migration

Local physical tables fell from 308 to 96, including the migration ledger. The retained Prisma schema contains 95 models. The forward migration removed 212 tables, 26 columns on retained tables, 75 obsolete enum types, 734 indexes, 299 FKs, 325 other constraints, 52 triggers and 13 trigger functions in the synthetic comparison. The immutable earlier SQL and ledger verification remain. The exact historically recognized staging catalog variant is fingerprinted before the physical drop and validated by the guarded release afterward. The migration refuses populated retirement targets and incompatible catalog drift. See [schema](../../prisma/schema.prisma), [exact purge migration](../../prisma/migrations/20261213150000_remove_retired_enterprise_architecture/migration.sql), and [release ledger](../../scripts/hr-migration-ledger.mjs).

## Verification and resolved failures

The production build, Prisma, TypeScript, ESLint, 2,551 unit tests, 58 PostgreSQL checks and 27 local HTTP assertions passed. Historical evidence failures caused by child-process restrictions passed once the test environment permitted subprocess access. The old checksum representation was traced to CRLF and verified without altering historical digests. Retired placement and governed-start fixtures were aligned to the retained contracts. The historical intermediate cutover harness is preserved in Git and restricted evidence outside the branch. See [Verification results](VERIFICATION-RESULTS.md).
