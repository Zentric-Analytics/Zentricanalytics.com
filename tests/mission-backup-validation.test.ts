import { describe, expect, it } from 'vitest';
import { productionBackupPolicyIssues } from '../scripts/hr-backup-policy.mjs';

describe('backup retention fails closed', () => {
  for (const key of ['DATABASE_PITR_RETENTION_DAYS', 'DATABASE_DAILY_BACKUP_RETENTION_DAYS', 'DATABASE_WEEKLY_BACKUP_RETENTION_DAYS', 'DATABASE_MONTHLY_ARCHIVE_RETENTION_YEARS']) {
    it.each([undefined, '', 'invalid', 'NaN', 'Infinity', '7.5', '-1'])(`${key} rejects %s`, value => {
      const env = { DATABASE_PITR_RETENTION_DAYS: '7', DATABASE_DAILY_BACKUP_RETENTION_DAYS: '90', DATABASE_WEEKLY_BACKUP_RETENTION_DAYS: '365', DATABASE_MONTHLY_ARCHIVE_RETENTION_YEARS: '15', [key]: value };
      const issues = productionBackupPolicyIssues(env);
      const phrase = key.includes('PITR') ? 'PITR retention' : key.includes('DAILY') ? 'Daily backup retention' : key.includes('WEEKLY') ? 'Weekly backup retention' : 'Monthly archive retention';
      expect(issues.some((issue: string) => issue.includes(phrase))).toBe(true);
    });
  }
});
