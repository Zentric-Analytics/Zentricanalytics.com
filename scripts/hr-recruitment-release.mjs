const globalMigration = '20261130000300_recruitment_global_references';
const maximum = '9223372036854775807';
const referenceSources = [
  ['Applicant', 'applicantNumber', 'APP'],
  ['JobApplication', 'applicationId', 'APL'],
  ['JobApplication', 'applicationReference', 'APL'],
  ['HrVacancy', 'vacancyNumber', 'VAC'],
];
const counters = ['HrRecruitmentNumberSequence', 'HrVacancyNumberSequence', 'HrRecruitmentGlobalNumberSequence'];

export function parseRecruitmentCutoverManifest(value) {
  try {
    const manifest = JSON.parse(value);
    const role = name => typeof name === 'string' && /^[a-zA-Z_][\w-]{0,62}$/.test(name);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !role(manifest.migrationRole) || !role(manifest.runtimeRole) || manifest.migrationRole === manifest.runtimeRole || !Array.isArray(manifest.legacyWriterRoles) || !manifest.legacyWriterRoles.length || manifest.legacyWriterRoles.length > 32 || manifest.legacyWriterRoles.some(name => !role(name) || [manifest.migrationRole, manifest.runtimeRole].includes(name)) || new Set(manifest.legacyWriterRoles).size !== manifest.legacyWriterRoles.length || !['releaseRef', 'approvalRef'].every(key => typeof manifest[key] === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{2,159}$/.test(manifest[key]))) throw new Error();
    return manifest;
  } catch { throw new Error('Release recruitment cutover manifest is required or invalid.'); }
}

export function verifyStagingRecruitmentHistory(prisma) {
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    const history = await inspectNumericHistory(tx);
    if (history.inspected !== referenceSources.length) {
      throw new Error('Release staging recruitment reference catalog is incomplete.');
    }
    if (history.legacyCounterCount !== 2 || history.globalCounterExists !== history.applied) {
      throw new Error('Release staging recruitment counter catalog and ledger disagree.');
    }
    return { inspectedReferenceColumns: history.inspected, pendingCutover: !history.applied };
  }, { isolationLevel: 'RepeatableRead' });
}

async function inspectNumericHistory(tx) {
  const columns = await tx.$queryRawUnsafe(`SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('Applicant','JobApplication','HrVacancy','HrRecruitmentNumberSequence','HrVacancyNumberSequence','HrRecruitmentGlobalNumberSequence','_prisma_migrations')`);
  const exists = (table, column) => columns.some(row => row.table === table && row.column === column);
  let inspected = 0;
  for (const [table, column, prefix] of referenceSources) {
    if (!exists(table, column)) continue;
    // The SQL identifiers and reference prefixes are fixed source constants.
    const [row] = await tx.$queryRawUnsafe(`WITH normalized AS (
      SELECT coalesce(nullif(ltrim(substring("${column}" FROM '^${prefix}-[0-9]{4}-([0-9]+)$'),'0'),''),'0') AS suffix
      FROM public."${table}" WHERE "${column}" ~ '^${prefix}-[0-9]{4}-[0-9]+$'
    ) SELECT count(*)::integer AS anomalies FROM normalized
      WHERE length(suffix)>19 OR (length(suffix)=19 AND suffix COLLATE "C">='${maximum}')`);
    if (row.anomalies) throw new Error('Release recruitment history contains unsafe numeric suffixes.');
    inspected++;
  }
  for (const table of counters) if (exists(table, 'lastValue')) {
    const [row] = await tx.$queryRawUnsafe(`SELECT count(*)::integer AS anomalies FROM public."${table}" WHERE "lastValue"<0 OR "lastValue">=${maximum}`);
    if (row.anomalies) throw new Error('Release recruitment counters lack safe allocation capacity.');
  }
  const ledger = exists('_prisma_migrations', 'migration_name') ? await tx.$queryRawUnsafe('SELECT finished_at IS NOT NULL AND rolled_back_at IS NULL AS finished FROM public._prisma_migrations WHERE migration_name=$1', globalMigration) : [];
  return {
    inspected,
    legacyCounterCount: counters.slice(0, 2).filter(table => exists(table, 'lastValue')).length,
    globalCounterExists: exists('HrRecruitmentGlobalNumberSequence', 'lastValue'),
    applied: ledger.some(row => row.finished),
    exists,
  };
}

/** Read-only admission. An operator manifest is not itself owner authorization. */
export async function verifyRecruitmentReleaseSafety(prisma, env = process.env, runtimePrisma) {
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    const [identity] = await tx.$queryRawUnsafe('SELECT current_user AS role, current_database() AS database, inet_server_addr()::text AS address, inet_server_port() AS port');
    let runtimeIdentity;
    if (env.MIGRATION_DATABASE_URL) {
      if (!runtimePrisma) throw new Error('Release recruitment runtime binding is required.');
      runtimeIdentity = await runtimePrisma.$transaction(async runtimeTx => {
        await runtimeTx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        const [row] = await runtimeTx.$queryRawUnsafe('SELECT current_user AS role, current_database() AS database, inet_server_addr()::text AS address, inet_server_port() AS port');
        return row;
      });
      if (['database', 'address', 'port'].some(key => runtimeIdentity[key] !== identity[key])) throw new Error('Release recruitment runtime binding does not match the isolated cutover target.');
      if (runtimeIdentity.role === identity.role) throw new Error('Release migration and runtime connections must authenticate as different database roles.');
    }
    const { inspected, legacyCounterCount, globalCounterExists, applied, exists } = await inspectNumericHistory(tx);
    if (applied && !globalCounterExists) throw new Error('Release recruitment ledger and catalog disagree.');
    if (!legacyCounterCount || applied) return { inspectedReferenceColumns: inspected, pendingCutover: false };
    const manifest = parseRecruitmentCutoverManifest(env.HR_RECRUITMENT_CUTOVER_MANIFEST);
    if (identity.role !== manifest.migrationRole) throw new Error('Release recruitment migration role does not match the cutover manifest.');
    if (!runtimeIdentity) throw new Error('Release recruitment requires separate migration and runtime bindings.');
    if (runtimeIdentity.role !== manifest.runtimeRole) throw new Error('Release recruitment runtime role does not match the cutover manifest.');
    const [runtime] = await tx.$queryRawUnsafe('SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname=$1', manifest.runtimeRole);
    if (!runtime?.rolcanlogin || runtime.rolsuper || runtime.rolcreaterole || runtime.rolcreatedb || runtime.rolbypassrls) throw new Error('Release recruitment runtime role is not independently restricted.');
    for (const name of [...manifest.legacyWriterRoles, manifest.runtimeRole]) {
      const [role] = await tx.$queryRawUnsafe('SELECT rolcanlogin FROM pg_roles WHERE rolname=$1', name);
      if (!role || (name !== manifest.runtimeRole && role.rolcanlogin)) throw new Error('Release recruitment legacy writers are not fenced.');
      for (const table of counters.slice(0, 2)) if (exists(table, 'lastValue')) {
        const [privilege] = await tx.$queryRawUnsafe('SELECT has_table_privilege($1,$2,\'INSERT,UPDATE\') AS writable', name, `public."${table}"`);
        if (privilege.writable) throw new Error('Release recruitment incompatible counter privileges remain.');
      }
      if (name !== manifest.runtimeRole) {
        const [sessions] = await tx.$queryRawUnsafe('SELECT count(*)::integer AS active FROM pg_stat_activity WHERE usename=$1 AND pid<>pg_backend_pid()', name);
        if (sessions.active) throw new Error('Release recruitment legacy writer sessions remain.');
      }
    }
    return { inspectedReferenceColumns: inspected, pendingCutover: true, fenceVerified: true, releaseRef: manifest.releaseRef, approvalRef: manifest.approvalRef };
  }, { isolationLevel: 'RepeatableRead' });
}
