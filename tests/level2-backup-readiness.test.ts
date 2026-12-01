import { expect, it } from 'vitest';
import { backupReadinessIssues } from '../scripts/hr-backup-policy.mjs';
const now=Date.parse('2026-12-01T12:00Z');
const valid={APP_ENV:'staging',DATABASE_BACKUP_PROVIDER:'synthetic-fixture',DATABASE_PITR_ENABLED:'true',DATABASE_PITR_RETENTION_DAYS:'7',BACKUP_LAST_RESTORE_TEST_AT:'2026-11-30T12:00Z'};
it.each([undefined,'','nonsense','Infinity','7.5','-1','6'])('rejects absent, nonfinite or noninteger retention: %s',value=>{
  expect(backupReadinessIssues({...valid,DATABASE_PITR_RETENTION_DAYS:value},now)).toContainEqual(expect.stringContaining('PITR retention'));
});
it.each(['2026-12-02T12:00Z','2026-01-01Z','not-a-date',undefined])('rejects future/stale/missing restore evidence: %s',value=>{
  expect(backupReadinessIssues({...valid,BACKUP_LAST_RESTORE_TEST_AT:value},now)).toContainEqual(expect.stringContaining('restore drill'));
});
it('admits consistent declarations while keeping production checks and environment admission intact',()=>{
  expect(backupReadinessIssues(valid,now)).toEqual([]);
  expect(backupReadinessIssues({...valid,APP_ENV:' Production '},now)).toContainEqual(expect.stringContaining('Daily backup retention'));
  expect(backupReadinessIssues({...valid,APP_ENV:'prod'},now)).toContainEqual(expect.stringContaining('APP_ENV'));
});
