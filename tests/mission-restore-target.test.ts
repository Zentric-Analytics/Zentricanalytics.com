import { describe, expect, it } from 'vitest';
import { restoreTargetIssues } from '../scripts/hr-restore-target.mjs';

const env = { APP_ENV: 'staging', DR_RESTORE_CONFIRM: 'isolated-restore', APPLICATION_BASE_URL: 'https://restore.example.test', DATABASE_URL: 'postgresql://synthetic:secret@localhost:5432/isolated_restore', DR_RESTORE_EXPECTED_DATABASE_URL: 'postgresql://localhost/isolated_restore', DR_RESTORE_SOURCE_DATABASE_URL: 'postgresql://source.invalid/source' };
describe('restore verification target safety', () => {
  it('accepts an explicitly declared distinct restore identity without requiring source credentials', () => {
    expect(restoreTargetIssues(env)).toEqual([]);
  });
  it.each([
    { APP_ENV: 'production' }, { DR_RESTORE_CONFIRM: '' }, { DATABASE_URL: 'postgresql://source.invalid/source' },
    { DR_RESTORE_SOURCE_DATABASE_URL: 'postgresql://different:credentials@LOCALHOST/isolated_restore?sslmode=require' },
    { DR_RESTORE_EXPECTED_DATABASE_URL: '' }, { DR_RESTORE_SOURCE_DATABASE_URL: '' },
    { APPLICATION_BASE_URL: 'https://production.example.test/restore' }, { APPLICATION_BASE_URL: 'https://production.example.test/?restore=true' },
    { APPLICATION_BASE_URL: 'http://restore.example.test' }, { DATABASE_URL: 'not-a-url' },
  ])('rejects unsafe or unverified isolation declarations: %j', override => {
    const issues = restoreTargetIssues({ ...env, ...override });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join(' ')).not.toContain('secret');
    expect(issues.join(' ')).not.toContain(env.DATABASE_URL);
  });
  it.each([
    '?host=/var/run/postgresql', '?host=/one&host=/two', '?%68ost=/socket',
    '?hostaddr=127.0.0.1', '?port=5432', '?dbname=source', '?options=-c%20search_path=public',
    '?sslmode=require&sslmode=require', '?unknown=value', '#fragment', '?schema=%C0%AF',
  ])('rejects routing overrides and ambiguous query declarations before admission: %s', suffix => {
    expect(restoreTargetIssues({ ...env, DATABASE_URL: `postgresql://restore.invalid/db${suffix}`, DR_RESTORE_EXPECTED_DATABASE_URL: `postgresql://restore.invalid/db${suffix}`, DR_RESTORE_SOURCE_DATABASE_URL: `postgresql://source.invalid/db${suffix}` }).length).toBeGreaterThan(0);
  });
  it.each(['127.0.0.1', '127.0.0.2', '[::1]', 'LOCALHOST.', 'localhost.localdomain'])('rejects known-equivalent loopback database aliases: %s', host => {
    expect(restoreTargetIssues({ ...env, DR_RESTORE_SOURCE_DATABASE_URL: `postgresql://${host}:5432/isolated_restore?schema=other` }).length).toBeGreaterThan(0);
  });
  it.each(['postgresql://host:0/db', 'postgresql://host:65536/db', 'postgresql://host/db/extra', 'postgresql://host/%00', 'postgresql://host/%GG', 'postgresql://127.1/db', 'postgresql://host../db', ' postgresql://host/db'])('rejects malformed target %s', value => {
    expect(restoreTargetIssues({ ...env, DATABASE_URL: value, DR_RESTORE_EXPECTED_DATABASE_URL: value }).length).toBeGreaterThan(0);
  });
  it('accepts independent TCP identities with reviewed TLS/pool options and normalized DNS case', () => {
    expect(restoreTargetIssues({ ...env, DATABASE_URL: 'postgresql://synthetic:secret@RESTORE.INVALID.:5432/db?sslmode=require&schema=public&connection_limit=2', DR_RESTORE_EXPECTED_DATABASE_URL: 'postgresql://restore.invalid/db', DR_RESTORE_SOURCE_DATABASE_URL: 'postgresql://source.invalid/db' })).toEqual([]);
  });
});
