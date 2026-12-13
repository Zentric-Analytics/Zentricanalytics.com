# Retained scheduled work, integrations and configuration

This is the candidate-source inventory. The staging website identity, auto-deploy state and outbox schedule were confirmed through Render metadata. Live runtime and provider settings require private verification.

| Component | Retained purpose and configuration |
| --- | --- |
| PostgreSQL and Prisma | Private staging database, transactional tenant data, role/grant catalog, migration ledger, technical counters, scoped audit and archival recovery evidence. Preserve exact database binding and validated role boundaries. |
| Authentication and recovery | Canonical company, existing owner, required grants, existing hash and MFA enrollment, session and encryption dependencies, invitation and reset controls. |
| Staging web | Public site, contact, careers and tracking, HR management, employee access, health routes, and guarded migration release. Keep staging identity and base URL. |
| Email outbox cron | Render staging cron `crn-d9lrvgou01pc738ooh3g` runs every five minutes. Reconcile historical send work and queue state before enabling post-release. |
| In-process work | Runtime outbox and vacancy publication scheduling are independently protected by worker settings and endpoint secrets. Verify actual switches and active consumers. |
| Email delivery | Employee and candidate notices and allowed contact receipts. Sender routing, policy boundaries, provider credential custody, safe hold and retry behavior. |
| Private document storage | Scoped provider/bucket/prefix, versions, encryption and protected metadata. Reconcile stage/applicant and employee references, quarantine objects, versions and any staging-disk legacy storage. |
| Malware scanning | Authenticated callback, quarantine and clean release, plus permission-bound downloads and audit. Verify actual scanning provider and custody. |
| Backup and restoration | Encrypted off-database recovery, protected access, verified restore and retention. Permanent enterprise archive tables remain excluded. |
| Public contact intake | Encrypted payloads, authorised review and privacy retention controls. Live holds and active review require custody reconciliation. |
| Recruiting teams and named reviewers | Vacancy-scoped reviewer authority, permissions and fallback. This supports recruiting independently of retired enterprise departments. |
| Case-scoped recruitment policies | Reapplications, waivers, amendments and specific verification flows where active. Standard Stage 1 intake relies on the assigned or named reviewer. Resolve actual configured consumers before preserving policy rows. |
| Administrative settings and numbering | Keep minimal working tenant settings and protected security policy. Preserve global or legacy numbering where reuse could conflict with external/history references. |
