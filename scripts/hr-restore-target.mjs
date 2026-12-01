const permittedArguments = new Set([
  'schema', 'connection_limit', 'connect_timeout', 'pool_timeout', 'socket_timeout',
  'statement_cache_size', 'pgbouncer', 'application_name', 'channel_binding',
  'sslmode', 'sslcert', 'sslrootcert', 'sslidentity', 'sslpassword', 'sslaccept',
]);

function databaseIdentity(value) {
  try {
    if (typeof value !== 'string' || !value || Array.from(value).some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) || /%(?![\da-f]{2})/i.test(value)) return null;
    decodeURIComponent(value);
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.hash || !url.pathname.slice(1)) return null;
    const seen = new Set();
    for (const [key] of url.searchParams) {
      // Socket host, libpq hostaddr/port/dbname, options and unknown overrides
      // are outside this TCP-only admission contract. Never guess precedence.
      if (!permittedArguments.has(key) || seen.has(key)) return null;
      seen.add(key);
    }
    decodeURIComponent(url.username);
    decodeURIComponent(url.password);
    const database = decodeURIComponent(url.pathname.slice(1));
    if (Array.from(database).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) || /[/\\]/.test(database)) return null;
    let host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host.endsWith('.') || /[%/,\\]/.test(host) || (url.port && Number(url.port) < 1)) return null;
    if (/^[\d.]+$/.test(host) && !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(host)) return null;
    if (/^\d+(?:\.\d+){3}$/.test(host) && host.split('.').some(octet => Number(octet) > 255)) return null;
    if (['localhost', 'localhost.localdomain', '[::1]'].includes(host) || /^127\./.test(host)) host = 'loopback';
    return JSON.stringify([host, url.port || '5432', database]);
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
