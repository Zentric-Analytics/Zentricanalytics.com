> Current owner-continuation amendment (December 1, 2026): K/L/M/N and the latest delivery receipt supersede earlier pending-provider, contact-timezone and connectivity statements below. Applicant source is a99cc5ab268efdf555e93b5a141e1a5fa89b45e5;3361 offline/94 isolated PG, types/lint/Next build passed. Earlier counts/source identities remain historical evidence, not the latest candidate. No live rollout is authorized.

# E. HRMS functional acceptance

The 21-module matrix records actual coverage instead of treating a successful build as interface acceptance. Every module's source page exists and was inspected for its real query/authorization dependencies. All 21 administration screens rendered under actual local password/MFA login. Seven employee self-service screens rendered. The employee could update only self-service profile fields, reload the saved details and was denied administration access.

The PostgreSQL server-page tests use real sessions, roles, permissions and queries. All 21 reject unauthenticated access. Nineteen administrative modules reject an unprivileged employee. Recruitment stages and security intentionally accept an authenticated user and apply their own scope/enrollment behavior. Their accessibility to a non-admin is not misreported as a defect.

Foreign sentinel fixtures cover department, position, user, employee, asset, hiring-team and audit entities where those values are projected. The tests inspect server output and client-bound props, excluding React implementation cycles. They do not execute client components or prove every entity/path is tenant-safe. Actual browser rendering is separate evidence.

Representative operations are covered for departments, assignment creation/end/reservations, legal-entity creation, settings, user suspension/reactivation, leave type/policy creation, probation, rehire, asset issue/receipt/return, hiring membership/deactivation, workflow publication/start/approval, report exports, clock capture and timesheets. Tests assert invalid submissions, foreign identities, persistence/audits, repeat behavior and selected race/failure cases.

The recruitment integration executes a synthetic eight-stage journey with real scope and role revocation, concurrent offer acceptance, one conversion/employee, preserved document links, single-use invitation, MFA and idempotent activation. Its candidate submissions/document metadata are synthetic fixtures; it does not prove a real browser upload or managed malware scan.

The department correction was tested through the actual rendered form: invalid code receives focused feedback, duplicate code preserves the draft, and corrected valid input creates one row with its audit. Database tests separately verify normalization, forged tenant rejection, concurrent duplicate handling, auth/role/MFA denials and rollback on audit failure.

The final browser retest showed the current position rather than the scheduled successor, hire date 2026-01-01, and assignment end 2026-12-06 UTC rather than the prior 12/5 display. Revoked supervisor authority was absent. The browser retest used candidate5; later writer/timesheet corrections were tested in PostgreSQL and the final candidate6 production build, not falsely attributed to that browser run.

Positions still require actual configured job profiles/default organization dimensions for full create/approval UI acceptance. Other remaining owner scenarios include real staffing structures, imported leave cases, complete provider/storage integrations, permitted worker behavior and actual-service employee access. No claim covers every UI mutation, browser/assistive-technology combination, pagination edge, production data shape or end-user workflow.

See hrms-acceptance-matrix.json for all 21 modules, their intended workflows, permissions, valid/invalid operations, isolation, audit/repeat evidence, findings and remaining owner acceptance. This is bounded engineering acceptance; the owner decides business acceptance of the actual configured service.
