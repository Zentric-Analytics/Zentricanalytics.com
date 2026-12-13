# Retained HRMS architecture

The verified implementation retains 95 Prisma models and an expected 96 physical tables in the application schema including the Prisma ledger. These inventories reflect the candidate, and the actual staging schema is pending inspection.

| Inventory | Coverage |
| --- | --- |
| [Models](assets/retained-models.tsv) | Every retained Prisma model, its domain, and why it is needed |
| [Physical tables](assets/retained-physical-tables.txt) | All expected application tables and the migration ledger |
| [Application pages and APIs](assets/retained-routes.tsv) | Every retained route, access surface and source path relative to the repository |
| [Permissions and role defaults](assets/retained-permissions.tsv) | All 72 retained permissions mapped to ADMIN, HR_ADMIN, EMPLOYEE and AUDITOR |
| [Operations and dependencies](assets/RETAINED-OPERATIONS.md) | Workers, scheduled operations, Render and provider integrations, authentication and required configuration |

The remaining HRMS modules cover company settings, user/role and employee management, protected documents and audit, hiring teams, vacancies, applicant tracking, screening, offers, agreements, case-level verification, final hiring and supervised employee access. Careers, application intake, tracking, contact and the public website remain.

Recruitment-specific teams assign scoped reviewer responsibilities and fallback per vacancy. They have no dependency on the removed enterprise teams, departments, legal entities, hierarchy, or Positions. Remaining case-specific policy records support recruitment reapplication, screening waivers, offer changes and approved verification flows where active. Their owners, authority, exact case and effective policy references are independently scoped. The live manifest must identify actual policy consumers before preserving rows. Standard Stage 1 intake uses an eligible named or team reviewer.

ADMIN and HR_ADMIN have privileged MFA expectations and scoped business permissions. The designated primary ADMIN has additional decision authority only where current server-side policy allows it. EMPLOYEE is self-scoped. AUDITOR receives read-only audit/report capabilities in the default matrix. The application and schema remain the source of truth for conditional authorization, with live grants to be verified separately.
