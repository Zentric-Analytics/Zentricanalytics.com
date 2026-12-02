> Current owner-continuation amendment (December 1, 2026): K/L/M/N and the latest delivery receipt supersede earlier pending-provider, contact-timezone and connectivity statements below. Applicant source is a99cc5ab268efdf555e93b5a141e1a5fa89b45e5;3361 offline/94 isolated PG, types/lint/Next build passed. Earlier counts/source identities remain historical evidence, not the latest candidate. No live rollout is authorized.

# H. Controlled deployment, recovery and monitoring plan

This is an execution plan, not execution authorization. No live step below has been performed. Source/test candidate: 5bc4d25baea9e609bda6768f77481de2d10230e4; runtime source: 9a23e95430bc543ffcbf488a65aa0a9e6d2f8ab9. Fresh technical review of 482b04c passed without a new confirmed defect. Safe publication and any later source correction must still be reconciled before choosing the deploy revision.

## 1. Establish the release identity and stop conditions

Resolve fresh feature/dev/main refs, ancestry, CI, hooks, bound web/cron/worker services and previews. Do not publish if a push can trigger an unauthorized action or if concurrent work is unresolved. Verify the exact built artifact's source tree and dependency lock. Retain the prior artifact and evidence off machine. Do not treat a local build ID as a deployed identity.

Required checks are TypeScript, lint, offline/PG regressions, current production build, dependency review, migration checksum/ledger safety, owner decision records and independent technical review. Stop on failed checks, source mismatch, unresolved critical/high defect or an unaccepted material limitation.

## 2. Prepare a concrete shared-staging approval packet

Target is srv-d8s6ovvavr4c73fctksg in the approved staging workspace, branch dev. Auto-deploy remains off. Supply the exact verified remote deploy SHA, actual database migration inventory, writer list, maintenance window, backup object/key-custody receipts and recovery plan. Current deploy is a2c1b1a; repository dev being newer does not mean migrations are applied.

The configured pre-deploy command is `yarn hr:release`. It is mutating: it checks configuration/ledger/writer safety, runs Prisma migrate deploy and performs governed bootstrap/role-permission reconciliation/preflight as applicable. Do not run it as a read-only check, bypass it or execute it twice casually. The release operator must understand and approve its actual diff/effects first.

`yarn hr:backup-readiness` checks declarations; provider custody and recovery must also be demonstrated. `yarn hr:recruitment-release-readiness` provides its bounded source/environment checks. `yarn hr:restore-drill` is for an explicitly guarded isolated restore target, never the production application database. Commands do not substitute for the real operator evidence.

## 3. Fence writers, back up and migrate only after approval

Quiesce every old application/job/manual writer and inspect effective privileges, prepared transactions and privileged functions. Independently verify an encrypted recoverable backup and separate runtime/migration identities. Record stop/start times and the allocator/counter inventory. Then execute the authorized migration path, inspect checksum/row/identifier/counter/FK/ledger results and prove old-writer refusal before allowing new writers. Preserve ambiguous historical records for approved case review.

This mission adds no SQL migration, but the old deployed revisions may still need earlier published migrations. Actual inventory is mandatory. Do not use destructive Prisma synchronization or treat down migration as safe recovery. Counter rollback requires fenced legacy writers and reconciled allocator values; never resume an incompatible old allocator blindly.

## 4. Validate staging with disabled sensitive integrations

Initially keep real email, retention deletion, financial output and unapproved scanners/workers disabled. Confirm environment/origin/branch/preview binding, MFA/tenant boundaries, department validation, current/future placements, position capacity, leave authority, employee profile, reports, time/timesheets and representative recruitment/asset/workflow actions using approved synthetic data.

Verify private storage/quarantine and genuine scanner provenance only after the provider contract and activation are approved. One bounded controlled-email test needs separate authorization and approved inbox/header evidence; unknown acceptance stops retry. Provision contact keys/authority grants only through the separately approved secret/access workflow.

## 5. Observe, stop or recover

Require health monitoring and alerts for application errors/latency, failed releases, DB privilege/connection/counter anomalies, audit persistence, scanner pending/failed/timeouts, outbox oldest-age/failures/uncertainty, worker overlap/timeouts/shutdown and backup/restore freshness. Current Render health paths are empty; configure and demonstrate approved probes/alerts before acceptance.

Stop on wrong source/artifact, privilege or tenant exposure, invalid migration/counter state, lost audit, duplicate/uncertain sends, premature document release, wrongful retention disposition, uncertified payroll output or failed health/restore criteria. Capture evidence and pause affected writers. Prefer a reviewed forward fix for schema changes. Roll back application artifacts only where the database/data contracts are compatible. A destructive restore requires its own authorization, measured data-loss decision and writer fencing; local restore timing is not the production recovery promise.

## 6. Production remains a distinct owner decision

After actual staging acceptance and resolved applicable obligations, present the exact production SHA, migrations, backup/recovery receipts, owner business decisions, monitoring evidence, worker/scanner/mail/privacy activation scope and rollback limits. Obtain explicit main promotion and production deployment authorization. Perform post-release identity, health, security, DB/ledger and approved business acceptance checks. No production action is authorized by this document.
