\set ON_ERROR_STOP on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '45s';
SET LOCAL lock_timeout = '5s';
\pset pager off

-- Connection target is established by the approved Render staging service shell.
-- This file emits counts and schema metadata only.
DO $target$
BEGIN
  IF current_database() <> 'zentric_analytics_staging' THEN
    RAISE EXCEPTION 'Staging PostgreSQL database identity mismatch';
  END IF;
END $target$;
SELECT current_database() AS database_name, version() AS postgres_version;
SELECT migration_name, checksum, finished_at, rolled_back_at
FROM public."_prisma_migrations" ORDER BY started_at, migration_name;

SELECT count(*) AS designated,
       count(*) FILTER (WHERE u.status='ACTIVE' AND u."deletedAt" IS NULL AND u."suspendedAt" IS NULL
          AND u."passwordHash" IS NOT NULL AND u."mfaEnabled" AND u."mfaSecretEncrypted" IS NOT NULL
          AND o.slug='zentric-analytics') AS canonical_login_ready,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public."HrEmployee" e WHERE e."userId"=u.id)) AS linked_employee,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public."HrFinalHiringOwner" f
          WHERE f."organizationId"=u."organizationId" AND f."userId"=u.id)) AS matching_hiring_owner
FROM public."HrUser" u JOIN public."HrOrganization" o ON o.id=u."organizationId" WHERE u."isPrimaryAdmin";

SELECT r.key AS role, p.key AS permission
FROM public."HrUser" u JOIN public."HrUserRole" g ON g."userId"=u.id AND g."revokedAt" IS NULL
JOIN public."HrRole" r ON r.id=g."roleId" AND r."organizationId"=u."organizationId"
LEFT JOIN public."HrRolePermission" rp ON rp."roleId"=r.id
LEFT JOIN public."HrPermission" p ON p.id=rp."permissionId" AND p."organizationId"=u."organizationId"
WHERE u."isPrimaryAdmin" ORDER BY r.key, p.key;

SELECT format('SELECT %L AS table_name, count(*) AS rows FROM %I.%I', schemaname||'.'||tablename, schemaname, tablename)
FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') AND schemaname NOT LIKE 'pg_%'
ORDER BY schemaname, tablename \gexec

SELECT c.conrelid::regclass AS relation, c.conname, c.contype, c.convalidated, pg_get_constraintdef(c.oid)
FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace
WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%' ORDER BY 1,2;
SELECT schemaname, tablename, indexname, indexdef FROM pg_indexes
WHERE schemaname NOT IN ('pg_catalog','information_schema') AND schemaname NOT LIKE 'pg_%' ORDER BY 1,2,3;
SELECT n.nspname, c.relname, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid)
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname NOT IN ('pg_catalog','information_schema') ORDER BY 1,2,3;
SELECT status::text, count(*) FROM public."HrEmailOutbox" GROUP BY 1 ORDER BY 1;
SELECT "lifecycleState", "legalHold", investigation, count(*) FROM public."ContactEnquiry" GROUP BY 1,2,3 ORDER BY 1,2,3;
-- Catalog and authorization details. User identities, credential material,
-- function bodies, SQL text from sessions, storage keys and mail payloads are omitted.
SELECT n.nspname AS schema_name, pg_get_userbyid(n.nspowner) AS owner_role
FROM pg_namespace n
WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
ORDER BY 1;

SELECT n.nspname, c.relname, c.relkind, pg_get_userbyid(c.relowner) AS owner_role,
       c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
  AND c.relkind IN ('r','p','v','m','S','f')
ORDER BY 1,2;

SELECT n.nspname, c.relname, a.attnum, a.attname, format_type(a.atttypid,a.atttypmod) AS data_type, a.attnotnull,
       a.attidentity, a.attgenerated
FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE a.attnum>0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m','f')
  AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
ORDER BY 1,2,3;

SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS arguments,
       p.prokind, p.prosecdef, pg_get_userbyid(p.proowner) AS owner_role,
       CASE WHEN p.prokind <> 'a' THEN encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') END AS definition_sha256
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
ORDER BY 1,2,3;

SELECT n.nspname, c.relname, c.relkind,
       encode(sha256(convert_to(pg_get_viewdef(c.oid),'UTF8')),'hex') AS definition_sha256
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('v','m') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
ORDER BY 1,2;

SELECT n.nspname, t.typname, e.enumsortorder, e.enumlabel
FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid
WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
ORDER BY 1,2,3;

SELECT n.nspname, c.relname,
       CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
       a.privilege_type, a.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault(CASE WHEN c.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,c.relowner))) a
WHERE c.relkind IN ('r','p','v','m','S','f')
  AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_%'
ORDER BY 1,2,3,4;

SELECT rolname, rolcanlogin, rolinherit, rolcreaterole, rolcreatedb, rolreplication,
       has_database_privilege(oid,current_database(),'CONNECT') AS can_connect,
       has_schema_privilege(oid,'public','CREATE') AS can_create_in_public
FROM pg_roles
WHERE rolname NOT LIKE 'pg_%' AND
      (has_database_privilege(oid,current_database(),'CONNECT') OR has_schema_privilege(oid,'public','USAGE'))
ORDER BY 1;

SELECT role.rolname AS granted_role, member.rolname AS member_role, m.admin_option, m.inherit_option, m.set_option
FROM pg_auth_members m JOIN pg_roles role ON role.oid=m.roleid JOIN pg_roles member ON member.oid=m.member
WHERE role.rolname NOT LIKE 'pg_%' AND member.rolname NOT LIKE 'pg_%'
  AND (has_database_privilege(member.oid,current_database(),'CONNECT') OR has_schema_privilege(member.oid,'public','USAGE'))
ORDER BY 1,2;

SELECT backend_type, coalesce(usename,'(unavailable)') AS database_role, coalesce(state,'(unavailable)') AS session_state,
       count(*) AS sessions, count(*) FILTER (WHERE xact_start IS NOT NULL) AS observable_open_transactions
FROM pg_stat_activity
WHERE datname=current_database() AND pid<>pg_backend_pid()
GROUP BY 1,2,3 ORDER BY 1,2,3;

-- Mail and document reconciliation totals. Exact external references belong in a
-- restricted manifest generated inside the authorized environment.
SELECT status::text, "dispatchPhase"::text, "holdReason"::text, count(*) AS messages,
       count(*) FILTER (WHERE "claimExpiresAt">CURRENT_TIMESTAMP) AS active_leases,
       count(*) FILTER (WHERE "providerMessageId" IS NOT NULL) AS with_provider_reference
FROM public."HrEmailOutbox" GROUP BY 1,2,3 ORDER BY 1,2,3;

SELECT status::text, count(*) AS invitations,
       count(*) FILTER (WHERE "expiresAt">CURRENT_TIMESTAMP AND "usedAt" IS NULL) AS current_unused
FROM public."HrAccountInvitation" GROUP BY 1 ORDER BY 1;

SELECT 'candidate' AS kind, provider, "scanStatus"::text, count(*) AS documents,
       count(*) FILTER (WHERE "storageVersionId" IS NOT NULL) AS versioned
FROM public."UploadedDocument" GROUP BY 1,2,3
UNION ALL
SELECT 'employee', "storageProvider", "scanStatus"::text, count(*),
       count(*) FILTER (WHERE "storageVersionId" IS NOT NULL)
FROM public."HrEmployeeDocumentVersion" GROUP BY 1,2,3 ORDER BY 1,2,3;

WITH primary_account AS (
  SELECT u.id, u."organizationId" FROM public."HrUser" u JOIN public."HrOrganization" o ON o.id=u."organizationId"
  WHERE u."isPrimaryAdmin" AND o.slug='zentric-analytics'
)
SELECT (SELECT count(*) FROM public."HrLoginAttempt" a JOIN primary_account p ON p.id=a."userId") AS login_evidence,
       (SELECT count(*) FROM public."HrPasswordResetToken" t JOIN primary_account p ON p.id=t."userId"
        WHERE t.status='ACTIVE' AND t."usedAt" IS NULL AND t."expiresAt">CURRENT_TIMESTAMP) AS active_password_recovery_tokens,
       (SELECT count(*) FROM public."HrAuditEvent" a JOIN primary_account p
        ON p."organizationId"=a."organizationId" AND p.id=a."entityId"
        WHERE a."entityType"='HrUser' AND (a.action LIKE 'hr.auth.%' OR a.action LIKE 'hr.password.%')) AS primary_security_audit_events;

COMMIT;
