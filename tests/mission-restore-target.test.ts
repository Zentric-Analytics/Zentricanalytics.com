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
});
