# Zentric Analytics HRMS desktop handover

**Read this directory in full before making changes.** This branch preserves the completed Cloud implementation and its technical evidence for the separate Codex desktop staging assignment.

| Item | Value |
| --- | --- |
| Repository | Zentric-Analytics/Zentricanalytics.com |
| Handover branch | feature/hrms-final-purge |
| GitHub dev baseline | 9fdaad63cb84dc4c7e0a50d7da40a2bfe20d0e3a |
| Verified implementation | 3092f7865dbf602a2af030072d350102f91794c3 |
| Final handover commit | Resolve the published feature branch tip and cross-check the handover checksum register |
| Purge migration | 20261213150000_remove_retired_enterprise_architecture |

The original administration audit found legacy organizational prerequisites and authorization restrictions that interfered with recruiting, offers and employee provisioning. The owner subsequently retired unused enterprise HRMS domains in favor of vacancy-driven recruitment, case-specific verification, primary administrator final hiring authority and secure employee access. The physical-retirement migration preserves the immutable history and verifies the exact prior staging organization catalog variant when applicable.

The code and SQL are complete at the verified implementation SHA. The automated verification and permanent deletion tests used isolated PostgreSQL 17 and did not change Render. The live PostgreSQL 18 inventory, real recovery backup and restoration, exact irreversible deletion manifest, authorization, merge, execution and staging deployment are still pending.

Preserve the existing primary administrator, security and technical dependencies. Do not replace the account or reset its password or MFA. Keep production and main outside scope. The company owner conducts manual browser acceptance on the clean release. The desktop session owns automated verification and must obtain explicit authorization for the exact irreversible operations and interruption before applying any.

## Read in this order

1. [Owner decisions](OWNER-DECISIONS.md)
2. [Implementation report](IMPLEMENTATION-REPORT.md)
3. [Release status](RELEASE-STATUS.md)
4. [Render staging and authorized access](RENDER-STAGING.md)
5. [Deletion manifest draft](DELETION-MANIFEST-DRAFT.md)
6. [Retained architecture inventory](ARCHITECTURE-INVENTORY.md)
7. [Verification results](VERIFICATION-RESULTS.md)
8. [Desktop next steps](NEXT-STEPS.md)
9. [Checksum register](SHA256SUMS.txt)

Keep the temporary branch until the owner separately authorizes deletion. The original Git bundle and restricted Cloud evidence stay out of GitHub. Their transfer arrangements are in [Verification results](VERIFICATION-RESULTS.md).
