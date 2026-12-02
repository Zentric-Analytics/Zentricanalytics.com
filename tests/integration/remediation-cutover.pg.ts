import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { expect, it } from 'vitest';
import { verifyRecruitmentReleaseSafety } from '../../scripts/hr-recruitment-release.mjs';
import { nextRecruitmentPublicNumber } from '../../src/lib/hr/recruitment/public-number';

it('rehearses populated69-to72-to77 upgrades, legacy quarantine, writer fence, runtime grants and overflow failure state', async () => {
  const original = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, original.hostname, original.port, original.pathname]).toEqual(['test', '127.0.0.1', '55439', '/za_mission_20261130']);
  const owner = new PrismaClient();
  const [directory] = await owner.$queryRawUnsafe<Array<{ directory: string }>>('SELECT current_setting(\'data_directory\') AS directory');
  // Admit only the two explicitly mission-owned clusters. Both suites also
  // require the fixed localhost URL above; never infer isolation from that URL.
  const allowedDirectories = [
    '../remediation/ZA-PRODUCTION-REMEDIATION-AND-FINALIZATION/pg-data',
    '../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS/pg-data',
  ].map(value => path.resolve(value).replaceAll('\\', '/').toLowerCase());
  expect(allowedDirectories).toContain(directory.directory.replaceAll('\\', '/').toLowerCase());
  const suffix = crypto.randomBytes(6).toString('hex'), database = `za_remediation_upgrade_${suffix}`, overflowDatabase = `za_remediation_overflow_${suffix}`;
  const oldRole = `za_old_${suffix}`, runtimeRole = `za_runtime_${suffix}`, rolePassword = crypto.randomBytes(24).toString('hex');
  await owner.$executeRawUnsafe(`CREATE DATABASE ${database}`);
  const url = new URL(original); url.pathname = `/${database}`;
  const fixtureRoot = directory.directory.replaceAll('\\', '/').toLowerCase().includes('/level2/')
    ? '../level2/ZA-LEVEL2-PRODUCTION-ACCEPTANCE-AND-RELEASE-READINESS'
    : '../remediation/ZA-PRODUCTION-REMEDIATION-AND-FINALIZATION';
  const project = path.resolve(`${fixtureRoot}/populated-${suffix}`);
  fs.mkdirSync(path.join(project, 'prisma/migrations'), { recursive: true });
  fs.copyFileSync('prisma/schema.prisma', path.join(project, 'prisma/schema.prisma'));
  fs.copyFileSync('prisma/migrations/migration_lock.toml', path.join(project, 'prisma/migrations/migration_lock.toml'));
  const migrations = fs.readdirSync('prisma/migrations').filter(name => /^\d{14}_/.test(name)).sort();
  // Rehearse the original three-migration cutover separately from subsequent
  // owner-approved governance additions. Historical69 bytes stay unchanged.
  const historical = migrations.filter(name => name < '20261130000000');
  expect(historical).toHaveLength(69);
  for (const name of historical) fs.cpSync(path.join('prisma/migrations', name), path.join(project, 'prisma/migrations', name), { recursive: true });
  function deploy(target: URL, label: string) {
    expect(target.hostname).toBe('127.0.0.1'); expect(target.port).toBe('55439');
    expect([`/${database}`, `/${overflowDatabase}`]).toContain(target.pathname);
    const result = spawnSync(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(project, 'prisma/schema.prisma')], { cwd: project, env: { ...process.env, DATABASE_URL: target.href }, encoding: 'utf8', windowsHide: true });
    fs.writeFileSync(path.join(project, `${label}.log`), (result.stdout + result.stderr).replaceAll(original.password, '[REDACTED]').replaceAll(rolePassword, '[REDACTED]'), { flag: 'wx' });
    return result.status;
  }
  expect(deploy(url, 'baseline69')).toBe(0);
  let db = new PrismaClient({ datasources: { db: { url: url.href } } });
  let runtime: PrismaClient | undefined, oldClient: PrismaClient | undefined, overflow: PrismaClient | undefined;
  const receipt: Record<string, unknown> = { database, overflowDatabase, project, baselineMigrations: 69, candidateMigrations: 72, noHistoricalSqlEdits: true };
  try {
    const org = await db.hrOrganization.create({ data: { slug: `cutover-${suffix}`, name: 'Synthetic populated upgrade' } });
    const otherOrg = await db.hrOrganization.create({ data: { slug: `cutover-other-${suffix}`, name: 'Synthetic second tenant' } });
    const user = await db.hrUser.create({ data: { organizationId: org.id, email: `${suffix}@example.test` } });
    const applicant = await db.applicant.create({ data: { organizationId: org.id, applicantNumber: 'APP-2097-000042', fullName: 'Synthetic Candidate', email: 'synthetic@example.test' } });
    const department = await db.hrDepartment.create({ data: { organizationId: org.id, code: 'SYN', name: 'Synthetic department' } });
    const team = await db.hrHiringTeam.create({ data: { organizationId: org.id, name: 'Synthetic team', createdById: user.id } });
    const vacancy = await db.hrVacancy.create({ data: { organizationId: org.id, vacancyNumber: 'VAC-2097-000025', publicSlug: `synthetic-${suffix}`, title: 'Synthetic role', departmentId: department.id, hiringTeamId: team.id, vacancyOwnerId: user.id, responsibleHrTeamId: team.id, employmentType: 'FULL_TIME', workMode: 'REMOTE', numberOfOpenings: 1, description: 'Synthetic populated fixture', responsibilities: [], minimumQualifications: [], preferredQualifications: [], requiredDocuments: [], screeningQuestions: [], createdById: user.id, updatedById: user.id } });
    const application = await db.jobApplication.create({ data: { organizationId: org.id, vacancyId: vacancy.id, applicantId: applicant.id, applicationId: 'APL-2097-000140', applicationReference: 'APL-2097-000150', roleAppliedFor: 'Synthetic role', status: 'Under Review' } });
    await db.$executeRawUnsafe('INSERT INTO public."UploadedDocument" (id,"applicationId",kind,"fileName","mimeType","sizeBytes",provider,"storageKey",restricted) VALUES ($1,$2,\'Stage 1 CV\',\'synthetic.pdf\',\'application/pdf\',4,\'local-private\',\'legacy/synthetic.pdf\',true)', `legacy-${suffix}`, application.id);
    await db.hrRecruitmentNumberSequence.createMany({ data: [{ organizationId: org.id, kind: 'APPLICANT', year: 2097, lastValue: 100 }, { organizationId: otherOrg.id, kind: 'APPLICANT', year: 2097, lastValue: 75 }, { organizationId: org.id, kind: 'APPLICATION', year: 2097, lastValue: 120 }] });
    await db.hrVacancyNumberSequence.create({ data: { organizationId: org.id, year: 2097, lastValue: 20 } });
    const employee = await db.hrEmployee.create({ data: { organizationId: org.id, employeeNumber: 'SYN', legalFirstName: 'Synthetic', lastName: 'Employee' } });
    const type = await db.hrLeaveType.create({ data: { organizationId: org.id, code: 'SYN', name: 'Synthetic leave' } });
    const policy = await db.hrLeavePolicy.create({ data: { organizationId: org.id, leaveTypeId: type.id, name: 'Synthetic policy', version: 1, entitlement: 5, effectiveFrom: new Date('2097-01-01Z') } });
    const balance = await db.hrLeaveBalance.create({ data: { organizationId: org.id, employeeId: employee.id, leaveTypeId: type.id, leavePolicyId: policy.id, periodYear: 2097 } });
    const schedule = await db.hrWorkSchedule.create({ data: { organizationId: org.id, code: 'SYN', name: 'Synthetic schedule' } });
    const scheduleVersion = await db.hrWorkScheduleVersion.create({ data: { workScheduleId: schedule.id, version: 1, timezone: 'UTC', weeklyPattern: {}, effectiveFrom: new Date('2097-01-01Z'), createdById: user.id } });
    const calendar = await db.hrHolidayCalendar.create({ data: { organizationId: org.id, code: 'SYN', name: 'Synthetic calendar' } });
    const calendarVersion = await db.hrHolidayCalendarVersion.create({ data: { holidayCalendarId: calendar.id, version: 1, timezone: 'UTC', effectiveFrom: new Date('2097-01-01Z'), createdById: user.id } });
    const request = await db.hrLeaveRequest.create({ data: { organizationId: org.id, employeeId: employee.id, leaveTypeId: type.id, leavePolicyId: policy.id, balanceId: balance.id, startDate: new Date('2097-01-01Z'), endDate: new Date('2097-01-02Z'), amount: 1, reason: 'Synthetic historical leave', requestedById: user.id } });
    const version = await db.hrLeaveRequestVersion.create({ data: { organizationId: org.id, requestId: request.id, employeeId: employee.id, version: 1, leavePolicyId: policy.id, workScheduleVersionId: scheduleVersion.id, holidayCalendarVersionId: calendarVersion.id, lifecycleStatus: 'UNDER_REVIEW', unit: 'DAYS', requestedAmount: 1, calculationSnapshot: {}, correlationId: crypto.randomUUID(), createdById: user.id } });
    await db.$executeRawUnsafe('INSERT INTO public."HrLeaveTransition" (id,"requestVersionId","toStatus","idempotencyKey","correlationId","createdAt") VALUES ($1,$2,\'SUBMITTED\',$1,$1,\'2097-01-01\'),($3,$2,\'UNDER_REVIEW\',$3,$3,\'2097-01-01\')', `old-first-${suffix}`, version.id, `old-second-${suffix}`);
    const before = await db.$queryRawUnsafe('SELECT id,"requestVersionId","toStatus","createdAt" FROM public."HrLeaveTransition" ORDER BY id');
    const oldCounters = await db.hrRecruitmentNumberSequence.findMany({ orderBy: [{ organizationId: 'asc' }, { kind: 'asc' }] });
    await expect(verifyRecruitmentReleaseSafety(db, {})).rejects.toThrow('manifest');
    await db.$disconnect();
    await owner.$executeRawUnsafe(`CREATE DATABASE ${overflowDatabase} TEMPLATE ${database}`);
    db = new PrismaClient({ datasources: { db: { url: url.href } } });
    await owner.$executeRawUnsafe(`CREATE ROLE ${oldRole} LOGIN PASSWORD '${rolePassword}'`);
    await owner.$executeRawUnsafe(`CREATE ROLE ${runtimeRole} LOGIN PASSWORD '${rolePassword}'`);
    await db.$executeRawUnsafe(`GRANT INSERT,UPDATE ON public."HrRecruitmentNumberSequence", public."HrVacancyNumberSequence" TO ${oldRole}`);
    const runtimeUrl = new URL(url); runtimeUrl.username = runtimeRole; runtimeUrl.password = rolePassword; runtimeUrl.searchParams.set('connection_limit', '1');
    runtime = new PrismaClient({ datasources: { db: { url: runtimeUrl.href } } });
    const oldUrl = new URL(runtimeUrl); oldUrl.username = oldRole;
    oldClient = new PrismaClient({ datasources: { db: { url: oldUrl.href } } });
    await oldClient.$queryRawUnsafe('SELECT 1');
    const manifest = { migrationRole: original.username, runtimeRole, legacyWriterRoles: [oldRole], releaseRef: `synthetic-${suffix}`, approvalRef: `synthetic-fixture-${suffix}` };
    const env = { MIGRATION_DATABASE_URL: url.href, HR_RECRUITMENT_CUTOVER_MANIFEST: JSON.stringify(manifest) };
    await expect(verifyRecruitmentReleaseSafety(db, env, runtime)).rejects.toThrow('not fenced');
    await owner.$executeRawUnsafe(`ALTER ROLE ${oldRole} NOLOGIN`);
    await expect(verifyRecruitmentReleaseSafety(db, env, runtime)).rejects.toThrow('privileges remain');
    await db.$executeRawUnsafe(`REVOKE INSERT,UPDATE ON public."HrRecruitmentNumberSequence", public."HrVacancyNumberSequence" FROM ${oldRole}`);
    await expect(verifyRecruitmentReleaseSafety(db, env, runtime)).rejects.toThrow('sessions remain');
    await oldClient.$disconnect(); oldClient = undefined;
    expect(await verifyRecruitmentReleaseSafety(db, env, runtime)).toMatchObject({ pendingCutover: true, fenceVerified: true });
    for (const name of migrations.filter(name => name.startsWith('20261130'))) fs.cpSync(path.join('prisma/migrations', name), path.join(project, 'prisma/migrations', name), { recursive: true });
    const started = Date.now(); expect(deploy(url, 'populated72')).toBe(0); receipt.migrationMilliseconds = Date.now() - started;
    expect(await db.$queryRawUnsafe('SELECT id,"requestVersionId","toStatus","createdAt" FROM public."HrLeaveTransition" ORDER BY id')).toEqual(before);
    expect(await db.hrLeaveTransition.count({ where: { appendOrder: null } })).toBe(2);
    expect(await db.hrRecruitmentNumberSequence.findMany({ orderBy: [{ organizationId: 'asc' }, { kind: 'asc' }] })).toEqual(oldCounters);
    expect((await db.jobApplication.findUniqueOrThrow({ where: { id: application.id } })).applicationReference).toBe('APL-2097-000150');
    await db.$executeRawUnsafe(`GRANT SELECT,INSERT,UPDATE ON public."HrRecruitmentGlobalNumberSequence" TO ${runtimeRole}`);
    await db.$executeRawUnsafe(`GRANT INSERT ON public."HrLeaveTransition" TO ${runtimeRole}`);
    await expect(runtime.$executeRawUnsafe('INSERT INTO public."HrLeaveTransition" (id,"requestVersionId","toStatus","idempotencyKey","correlationId") VALUES ($1,$2,\'WITHDRAWN\',$1,$1)', `runtime-denied-${suffix}`, version.id)).rejects.toThrow('permission denied for sequence');
    await db.$executeRawUnsafe(`GRANT USAGE ON SEQUENCE public."HrLeaveTransition_appendOrder_seq" TO ${runtimeRole}`);
    await runtime.$executeRawUnsafe('INSERT INTO public."HrLeaveTransition" (id,"requestVersionId","toStatus","idempotencyKey","correlationId") VALUES ($1,$2,\'WITHDRAWN\',$1,$1)', `runtime-allowed-${suffix}`, version.id);
    const values = await Promise.all(Array.from({ length: 8 }, () => runtime!.$transaction(tx => nextRecruitmentPublicNumber(tx, 'APPLICANT', new Date('2097-01-01Z')))));
    expect(new Set(values).size).toBe(8); expect(values).toContain('APP-2097-000101');
    await expect(runtime.$executeRawUnsafe('UPDATE public."HrRecruitmentNumberSequence" SET "lastValue"="lastValue"+1')).rejects.toThrow('permission denied');
    for (const name of migrations.filter(name => name >= '20261201000000')) fs.cpSync(path.join('prisma/migrations', name), path.join(project, 'prisma/migrations', name), { recursive: true });
    expect(deploy(url, 'populated77')).toBe(0);
    const legacy = await db.uploadedDocument.findUniqueOrThrow({ where: { id: `legacy-${suffix}` } });
    expect(legacy).toMatchObject({ applicationId: application.id, provider: 'local-private', storageKey: 'legacy/synthetic.pdf', scanStatus: 'PENDING', releasedAt: null, checksum: null, storageVersionId: null });
    await expect(db.uploadedDocument.update({ where: { id: legacy.id }, data: { scanStatus: 'CLEAN', releasedAt: new Date() } })).rejects.toThrow();
    expect(await db.contactEnquiry.count()).toBe(0);
    expect(await db.contactAuthorityGrant.count()).toBe(0);
    expect(await db.contactRetentionPolicy.count()).toBe(0);
    expect(await db.$queryRawUnsafe('SELECT id,"requestVersionId","toStatus","createdAt" FROM public."HrLeaveTransition" WHERE id IN ($1,$2) ORDER BY id', `old-first-${suffix}`, `old-second-${suffix}`)).toEqual(before);
    const applied = await db.$queryRawUnsafe<Array<{ name: string; checksum: string }>>('SELECT migration_name AS name, checksum FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name');
    expect(applied).toHaveLength(77);
    for (const row of applied) expect(row.checksum).toBe(crypto.createHash('sha256').update(fs.readFileSync(path.join('prisma/migrations', row.name, 'migration.sql'))).digest('hex'));
    Object.assign(receipt, { finalCandidateMigrations: 77, all77ChecksumsMatchImmutableSource: true, legacyApplicantCustodyPreservedAndPending: true, noContactPoliciesOrAuthorityGrantsActivated: true });
    const overflowUrl = new URL(url); overflowUrl.pathname = `/${overflowDatabase}`;
    overflow = new PrismaClient({ datasources: { db: { url: overflowUrl.href } } });
    await overflow.applicant.update({ where: { id: applicant.id }, data: { applicantNumber: 'APP-2097-9223372036854775808' } });
    await expect(verifyRecruitmentReleaseSafety(overflow, {})).rejects.toThrow('unsafe numeric suffixes');
    expect(deploy(overflowUrl, 'controlled-raw-overflow-failure')).not.toBe(0);
    const failed = await overflow.$queryRawUnsafe<Array<{ finished: boolean }>>('SELECT finished_at IS NOT NULL AS finished FROM public._prisma_migrations WHERE migration_name=\'20261130000300_recruitment_global_references\'');
    expect(failed).toEqual([{ finished: false }]);
    expect((await overflow.$queryRawUnsafe<Array<{ absent: boolean }>>('SELECT to_regclass(\'public."HrRecruitmentGlobalNumberSequence"\') IS NULL AS absent'))[0].absent).toBe(true);
    expect((await overflow.applicant.findUniqueOrThrow({ where: { id: applicant.id } })).applicantNumber).toBe('APP-2097-9223372036854775808');
    Object.assign(receipt, { seededMaxima: { APPLICANT: 100, APPLICATION: 150, VACANCY: 25 }, historicalIdsAndCountersPreserved: true, historicalNullEvents: 2, restrictedRuntimeSequenceGrantTested: true, legacyWriterFenceObserved: true, concurrentGlobalAllocations: values, rawOverflowFailureLedgerPreserved: true, overflowIdentifierPreserved: true, limits: 'New full-schema synthetic populated databases; not production-sized locks/load, live grants/cutover or permission to repair history. No failed ledger or old identifier rewritten. Roles/databases retained as evidence.' });
    fs.writeFileSync(path.join(project, 'acceptance.json'), JSON.stringify(receipt, null, 2));
  } finally {
    await oldClient?.$disconnect(); await runtime?.$disconnect(); await overflow?.$disconnect(); await db.$disconnect(); await owner.$disconnect();
  }
}, 60_000);
