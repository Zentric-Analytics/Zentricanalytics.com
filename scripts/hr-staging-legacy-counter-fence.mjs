const stagingDatabase = "zentric_analytics_staging";
const stagingHost = "dpg-d8s9itj6sc1c73c6vsl0-a";
const counters = ["HrRecruitmentNumberSequence", "HrVacancyNumberSequence"];
const qualifiedCounters = counters.map((table) => `public."${table}"`);
const fenceName = "hr_staging_legacy_counter_fence_v1";
const fenceFunction = `public.${fenceName}`;
const fenceBody = [
  "BEGIN",
  "  RAISE EXCEPTION 'Staging legacy recruitment counters are read-only' USING ERRCODE = '55000';",
  "END;",
].join("\n");
const triggerType = 2 + 4 + 8 + 16 + 32; // BEFORE STATEMENT INSERT/DELETE/UPDATE/TRUNCATE

class StagingFenceError extends Error {}
class StagingClientConflictError extends StagingFenceError {}

const verificationBudgetMs = 12_000;
const verificationRetryDelaysMs = [1_500, 3_000];
const verificationDeadlineError = () => new StagingFenceError("Release staging counter fence verification deadline exceeded.");
const remainingVerificationMs = (deadline) => Math.floor(deadline - performance.now());

function stagingRole(env) {
  if (
    env.HR_STAGING_RELEASE_PHASE !== "shared-default" ||
    env.HR_RELEASE_EXECUTION_CONFIRM !== "apply-approved-release" ||
    env.APP_ENV !== "staging" || env.RENDER !== "true" || env.IS_PULL_REQUEST !== "false" ||
    env.RENDER_SERVICE_ID !== "srv-d8s6ovvavr4c73fctksg" || env.RENDER_SERVICE_TYPE !== "web" ||
    env.RENDER_GIT_BRANCH !== "dev" || env.RENDER_GIT_REPO_SLUG !== "Zentric-Analytics/Zentricanalytics.com" ||
    !["https://staging.zentricanalytics.com", "https://staging.zentricanalytics.com/"].includes(env.APPLICATION_BASE_URL)
  ) {
    throw new StagingFenceError("Release staging counter fence target is not approved.");
  }

  try {
    const url = new URL(env.DATABASE_URL);
    const role = decodeURIComponent(url.username);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== stagingHost ||
      (url.port && url.port !== "5432") || url.pathname !== `/${stagingDatabase}` || url.hash ||
      !role || !url.password || [...url.searchParams.keys()].some((key) =>
        !["connect_timeout", "connection_limit", "pool_timeout", "schema", "sslmode"].includes(key)
      ) || url.searchParams.getAll("schema").some((schema) => schema !== "public")
    ) throw new Error();
    return role;
  } catch {
    throw new StagingFenceError("Release staging counter fence requires the approved private database connection.");
  }
}

async function assertDatabaseTarget(tx, role) {
  const [target] = await tx.$queryRawUnsafe(`
    SELECT current_database() = $1 AND current_schema() = 'public'
           AND session_user = $2 AND session_user = current_user
           AND pg_catalog.inet_server_port() = 5432 AND NOT pg_catalog.pg_is_in_recovery()
           AND d.datdba = r.oid AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolreplication
           AND pg_catalog.has_schema_privilege(current_user, 'public', 'CREATE') AS valid
    FROM pg_catalog.pg_database d JOIN pg_catalog.pg_roles r ON r.rolname = current_user
    WHERE d.datname = current_database()
  `, stagingDatabase, role);
  if (target?.valid !== true) {
    throw new StagingFenceError("Release staging counter fence database ownership is unverified.");
  }
}

/** Check the same staging owner binding before reading the release ledger. */
export async function assertSharedStagingDatabase(prisma, env = process.env) {
  const role = stagingRole(env);
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '5000ms'");
      await assertDatabaseTarget(tx, role);
    }, { maxWait: 2_000, timeout: 8_000 });
  } catch (error) {
    if (error instanceof StagingFenceError) throw error;
    throw new StagingFenceError("Release staging counter fence database verification failed.");
  }
}

async function assertNoOtherClients(tx) {
  // pg_stat_activity can cache a snapshot for the rest of a transaction.
  await tx.$queryRawUnsafe("SELECT pg_catalog.pg_stat_clear_snapshot() IS NULL AS cleared");
  const rows = await tx.$queryRawUnsafe(`
    SELECT NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_catalog.pg_backend_pid()
        AND (backend_type IS NULL OR backend_type IN ('client backend', 'logical replication worker', 'background worker'))
    ) AS clients_clear, NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_prepared_xacts WHERE database = current_database()
    ) AS prepared_clear
  `);
  const state = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
  const conflictMessage = "Release staging counter fence found another client or prepared transaction.";
  // Only a definite other-client conflict can be retried. A prepared transaction
  // (even alongside another client) or an unexpected result always fails closed.
  if (state?.prepared_clear !== true || typeof state?.clients_clear !== "boolean") {
    throw new StagingFenceError(conflictMessage);
  }
  if (state.clients_clear === false) {
    throw new StagingClientConflictError(conflictMessage);
  }
}

async function assertCounterTables(tx) {
  const tables = await tx.$queryRawUnsafe(`
    SELECT c.relname::text AS name,
           c.relkind = 'r' AND NOT c.relispartition AND NOT c.relhasrules
           AND c.relowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user)
           AND NOT EXISTS (
             SELECT 1 FROM pg_catalog.pg_inherits i WHERE c.oid IN (i.inhrelid, i.inhparent)
           ) AS valid
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname::text IN ($1, $2)
  `, ...counters);
  if (tables.length !== counters.length || !counters.every((name) =>
    tables.some((table) => table.name === name && table.valid === true)
  )) {
    throw new StagingFenceError("Release staging counter fence legacy table catalog differs.");
  }
}

async function inspectFence(tx) {
  const functions = await tx.$queryRawUnsafe(`
    SELECT p.pronargs = 0 AND p.pronargdefaults = 0 AND p.prokind = 'f' AND NOT p.proretset
           AND NOT p.prosecdef AND NOT p.proleakproof AND NOT p.proisstrict AND p.provariadic = 0
           AND p.proallargtypes IS NULL AND p.proargmodes IS NULL AND p.proargnames IS NULL
           AND p.proargdefaults IS NULL AND p.protrftypes IS NULL
           AND p.provolatile = 'v' AND p.proparallel = 'u' AND l.lanname = 'plpgsql'
           AND p.prorettype = 'pg_catalog.trigger'::regtype AND p.prosrc = $2
           AND p.probin IS NULL AND p.prosqlbody IS NULL AND p.prosupport::oid = 0
           AND p.proconfig = ARRAY['search_path=pg_catalog']::text[]
           AND pg_catalog.pg_get_userbyid(p.proowner) = current_user
           AND NOT EXISTS (
             SELECT 1 FROM pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
             WHERE acl.grantee <> p.proowner OR acl.grantor <> p.proowner OR acl.privilege_type <> 'EXECUTE'
           ) AND pg_catalog.has_function_privilege(current_user, p.oid, 'EXECUTE')
           AND NOT EXISTS (
             SELECT 1 FROM pg_catalog.pg_depend d
             WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
           ) AS exact
    FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_language l ON l.oid = p.prolang
    WHERE n.nspname = 'public' AND p.proname::text = $1
  `, fenceName, fenceBody);
  const triggers = await tx.$queryRawUnsafe(`
    SELECT c.relname::text AS name,
           s.nspname = 'public' AND t.tgname::text = $1 AND n.nspname = 'public' AND p.proname::text = $1
           AND NOT t.tgisinternal AND t.tgenabled = 'A' AND t.tgtype = $4
           AND t.tgnargs = 0 AND pg_catalog.octet_length(t.tgargs) = 0 AND t.tgattr::text = ''
           AND t.tgparentid = 0 AND t.tgconstraint = 0 AND t.tgconstrrelid = 0 AND t.tgconstrindid = 0
           AND NOT t.tgdeferrable AND NOT t.tginitdeferred AND t.tgqual IS NULL
           AND t.tgoldtable IS NULL AND t.tgnewtable IS NULL AS exact
    FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace s ON s.oid = c.relnamespace
    JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE t.tgname::text = $1 OR (n.nspname = 'public' AND p.proname::text = $1)
      OR (s.nspname = 'public' AND c.relname::text IN ($2, $3) AND NOT t.tgisinternal)
  `, fenceName, ...counters, triggerType);
  if (!functions.length && !triggers.length) return false;
  if (functions.length === 1 && functions[0].exact === true && triggers.length === counters.length &&
    counters.every((name) => triggers.some((trigger) => trigger.name === name && trigger.exact === true))) return true;
  throw new StagingFenceError("Release staging counter fence catalog contains unexpected objects.");
}

/** Run after provenance, ledger, and the live maintenance bridge have been independently verified. */
export async function installStagingLegacyCounterFence(prisma, env = process.env) {
  const role = stagingRole(env);
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '1500ms'");
      await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '5000ms'");
      await assertDatabaseTarget(tx, role);
      await assertNoOtherClients(tx);
      await assertCounterTables(tx);
      await tx.$executeRawUnsafe(`LOCK TABLE ${qualifiedCounters.join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
      await assertNoOtherClients(tx);
      await assertCounterTables(tx);
      const installed = !(await inspectFence(tx));
      if (installed) {
        await tx.$executeRawUnsafe(`CREATE FUNCTION ${fenceFunction}() RETURNS pg_catalog.trigger
          LANGUAGE plpgsql VOLATILE SECURITY INVOKER PARALLEL UNSAFE SET search_path TO pg_catalog
          AS $staging_fence$${fenceBody}$staging_fence$`);
        await tx.$executeRawUnsafe(`REVOKE EXECUTE ON FUNCTION ${fenceFunction}() FROM PUBLIC`);
        for (const table of qualifiedCounters) {
          await tx.$executeRawUnsafe(`CREATE TRIGGER ${fenceName} BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
            ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION ${fenceFunction}()`);
          await tx.$executeRawUnsafe(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${fenceName}`);
        }
        if (!(await inspectFence(tx))) {
          throw new StagingFenceError("Release staging counter fence catalog verification failed.");
        }
      }
      await assertNoOtherClients(tx);
      return { installed, verifiedTables: counters.length };
    }, { isolationLevel: "ReadCommitted", maxWait: 2_000, timeout: 20_000 });
  } catch (error) {
    if (error instanceof StagingFenceError) throw error;
    throw new StagingFenceError("Release staging counter fence transaction failed.");
  }
}

/** Verify after Prisma migrates. A missing fence here is a failure, not a reason to create one. */
export async function verifyStagingLegacyCounterFence(prisma, env = process.env) {
  const deadline = performance.now() + verificationBudgetMs;
  try {
    for (let attempt = 0; attempt <= verificationRetryDelaysMs.length; attempt++) {
      const role = stagingRole(env);
      const remaining = remainingVerificationMs(deadline);
      if (remaining < 2) throw verificationDeadlineError();
      // Bound admission plus execution against one monotonic budget. Prisma
      // cleanup/disconnect cannot be forcibly cancelled; reject any late result.
      const maxWait = Math.min(2_000, Math.floor(remaining / 2));
      const timeout = Math.min(12_000, remaining - maxWait);
      try {
        const result = await prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
          await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${Math.min(5_000, timeout)}ms'`);
          await assertDatabaseTarget(tx, role);
          await assertCounterTables(tx);
          if (!(await inspectFence(tx))) {
            throw new StagingFenceError("Release staging counter fence is absent.");
          }
          await assertNoOtherClients(tx);
          return { verifiedTables: counters.length };
        }, { isolationLevel: "RepeatableRead", maxWait, timeout });
        if (performance.now() >= deadline) throw verificationDeadlineError();
        return result;
      } catch (error) {
        if (!(error instanceof StagingClientConflictError)) throw error;
        if (performance.now() >= deadline) throw verificationDeadlineError();
        if (attempt === verificationRetryDelaysMs.length) throw error;
        const delay = verificationRetryDelaysMs[attempt];
        if (remainingVerificationMs(deadline) < delay + 2) throw verificationDeadlineError();
        // The transaction has settled. Disconnect before waiting so the release
        // pool does not keep a session attached. A failed disconnect is fatal.
        await prisma.$disconnect();
        if (remainingVerificationMs(deadline) < delay + 2) throw verificationDeadlineError();
        await new Promise((resolve) => setTimeout(resolve, delay));
        // Revalidate identity and all catalogs in a fresh transaction on retry.
      }
    }
    throw verificationDeadlineError();
  } catch (error) {
    if (error instanceof StagingFenceError) throw error;
    throw new StagingFenceError("Release staging counter fence verification failed.");
  }
}
