function databaseIdentity(value) {
  try {
    const url = new URL(String(value ?? ''));
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname.slice(1)) return null;
    return `${url.hostname.toLowerCase()}:${url.port || '5432'}/${decodeURIComponent(url.pathname.slice(1))}`;
  } catch { return null; }
}

/** Validate declared isolation before constructing a client or connecting. */
export function restoreTargetIssues(env) {
  const issues = [];
  if (env.APP_ENV !== 'staging' || env.DR_RESTORE_CONFIRM !== 'isolated-restore') issues.push('An explicitly confirmed staging-class isolated restore is required.');
  const target = databaseIdentity(env.DATABASE_URL);
  const expected = databaseIdentity(env.DR_RESTORE_EXPECTED_DATABASE_URL);
  const source = databaseIdentity(env.DR_RESTORE_SOURCE_DATABASE_URL);
  if (!target || !expected || target !== expected) issues.push('The restore database must match its independently declared expected identity.');
  if (!source || source === target) issues.push('A distinct source database identity must be declared.');
  try {
    const url = new URL(String(env.APPLICATION_BASE_URL ?? ''));
    if (url.protocol !== 'https:' || !url.hostname.split(/[.-]/).includes('restore') || url.username || url.password || url.search || url.hash) throw new Error();
  } catch { issues.push('The application origin must identify an HTTPS restore host.'); }
  return issues;
}
