import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../../src/lib/prisma';
import { deliverContactEnquiry } from '../../src/lib/contact-enquiry';
import { sealHrCredential } from '../../src/lib/hr/auth/crypto';
import { reserveUnit5Request, cancelUnit5Leave, transitionUnit5Request } from '../../src/lib/hr/leave/unit5-accounting';
import { readReleaseMigrations, verifyReleaseMigrationLedger } from '../../scripts/hr-migration-ledger.mjs';

const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
assert.equal(process.env.APP_ENV, 'test');
assert.equal(target.hostname, '127.0.0.1');
assert.equal(target.port, '55439');
assert.equal(target.pathname, '/za_mission_20261130');
const run = crypto.randomUUID();
const passed: string[] = [];
function pass(name: string) { passed.push(name); console.log(`PASS ${name}`); }

try {
  const identity = await prisma.$queryRaw<Array<{ database: string; port: number; host: string }>>`SELECT current_database() AS database, inet_server_port() AS port, inet_server_addr()::text AS host`;
  assert.deepEqual(identity, [{ database: 'za_mission_20261130', port: 55439, host: '127.0.0.1/32' }]);
  pass('isolated database target identity');
  const migrations = await readReleaseMigrations();
  await verifyReleaseMigrationLedger(prisma, migrations, 'test');
  const changedSource = migrations.map((item, index) => index === 0 ? { ...item, checksum: '0'.repeat(64) } : item);
  await assert.rejects(verifyReleaseMigrationLedger(prisma, changedSource, 'test'), /checksum differs/);
  await assert.rejects(verifyReleaseMigrationLedger(prisma, migrations.slice(0, -1), 'test'), /outside the candidate source/);
  pass('read-only release ledger accepts matching migrations and rejects checksum drift and an unsupported ledger entry');

  const store = {
    create: (data: Parameters<typeof prisma.contactEnquiry.create>[0]['data']) => prisma.contactEnquiry.create({ data }),
    findUnique: (input: Parameters<typeof prisma.contactEnquiry.findUnique>[0]) => prisma.contactEnquiry.findUnique(input),
    update: (input: Parameters<typeof prisma.contactEnquiry.update>[0]) => prisma.contactEnquiry.update(input),
  };
  let invocations = 0;
  const send = async () => { invocations++; return { provider: 'resend', status: 'sent', invoked: true, providerMessageId: 'synthetic-provider-acceptance' } as const; };
  const data = { fullName: 'Synthetic Contact', workEmail: 'synthetic@example.test', phoneNumber: '', organization: '', serviceNeed: 'Software Engineering', projectBudget: 'Not sure yet', message: 'Synthetic local database acceptance enquiry.' };
  const id = crypto.randomUUID();
  const results = await Promise.all(Array.from({ length: 8 }, () => deliverContactEnquiry({ store, seal: sealHrCredential, send }, id, data, 'owned@example.test')));
  assert(results.includes('ACCEPTED'));
  assert.equal(invocations, 1);
  const receipt = await prisma.contactEnquiry.findUniqueOrThrow({ where: { id } });
  assert.equal(receipt.status, 'ACCEPTED');
  assert(!receipt.payloadEncrypted.includes(data.message));
  assert.equal(await deliverContactEnquiry({ store, seal: sealHrCredential, send }, id, data, 'owned@example.test'), 'ACCEPTED');
  assert.equal(invocations, 1);
  pass('eight concurrent contact requests invoke the synthetic provider once, encrypt content, and replay safely');
  const uncertainId = crypto.randomUUID();
  const uncertainStore = { ...store, update: async () => { throw new Error('Synthetic post-acceptance persistence failure'); } };
  assert.equal(await deliverContactEnquiry({ store: uncertainStore, seal: sealHrCredential, send }, uncertainId, data, 'owned@example.test'), 'UNCERTAIN');
  assert.equal(await deliverContactEnquiry({ store, seal: sealHrCredential, send }, uncertainId, data, 'owned@example.test'), 'DISPATCHING');
  assert.equal(invocations, 2);
  pass('accepted contact outcome persistence failure retains intent and never replays');

  const organization = await prisma.hrOrganization.create({ data: { slug: `mission-${run}`, name: 'Synthetic mission organization' } });
  const author = await prisma.hrUser.create({ data: { organizationId: organization.id, email: `${run}-employee@example.test` } });
  const reviewer = await prisma.hrUser.create({ data: { organizationId: organization.id, email: `${run}-reviewer@example.test` } });
  const employee = await prisma.hrEmployee.create({ data: { organizationId: organization.id, employeeNumber: `fixture-${run}`, legalFirstName: 'Synthetic', lastName: 'Employee' } });
  const type = await prisma.hrLeaveType.create({ data: { organizationId: organization.id, code: 'SYNTHETIC', name: 'Synthetic leave' } });
  const policy = await prisma.hrLeavePolicy.create({ data: { organizationId: organization.id, leaveTypeId: type.id, name: 'Synthetic policy', version: 1, entitlement: 5, effectiveFrom: new Date('2026-01-01Z') } });
  const balance = await prisma.hrLeaveBalance.create({ data: { organizationId: organization.id, employeeId: employee.id, leaveTypeId: type.id, leavePolicyId: policy.id, periodYear: 2026 } });
  const schedule = await prisma.hrWorkSchedule.create({ data: { organizationId: organization.id, code: 'SYNTHETIC', name: 'Synthetic work schedule' } });
  const scheduleVersion = await prisma.hrWorkScheduleVersion.create({ data: { workScheduleId: schedule.id, version: 1, timezone: 'UTC', weeklyPattern: {}, effectiveFrom: new Date('2026-01-01Z'), createdById: author.id } });
  const calendar = await prisma.hrHolidayCalendar.create({ data: { organizationId: organization.id, code: 'SYNTHETIC', name: 'Synthetic holiday calendar' } });
  const calendarVersion = await prisma.hrHolidayCalendarVersion.create({ data: { holidayCalendarId: calendar.id, version: 1, timezone: 'UTC', effectiveFrom: new Date('2026-01-01Z'), createdById: author.id } });
  const account = await prisma.hrLeaveAccount.create({ data: { organizationId: organization.id, employeeId: employee.id, leaveTypeId: type.id, unit: 'DAYS' } });
  const period = await prisma.hrLeaveAccountPeriod.create({ data: { accountId: account.id, leavePolicyId: policy.id, periodStart: new Date('2026-01-01Z'), periodEnd: new Date('2027-01-01Z'), granted: 5 } });
  async function request(amount: number) {
    const legacy = await prisma.hrLeaveRequest.create({ data: { organizationId: organization.id, employeeId: employee.id, leaveTypeId: type.id, leavePolicyId: policy.id, balanceId: balance.id, startDate: new Date('2026-12-01Z'), endDate: new Date('2026-12-02Z'), amount, status: 'PENDING', reason: 'Synthetic integration request', requestedById: author.id } });
    const version = await prisma.hrLeaveRequestVersion.create({ data: { organizationId: organization.id, requestId: legacy.id, version: 1, employeeId: employee.id, leavePolicyId: policy.id, workScheduleVersionId: scheduleVersion.id, holidayCalendarVersionId: calendarVersion.id, lifecycleStatus: 'UNDER_REVIEW', unit: 'DAYS', requestedAmount: amount, calculationSnapshot: {}, correlationId: crypto.randomUUID(), createdById: author.id, segments: { create: { accountPeriodId: period.id, sequence: 1, localDate: new Date('2026-12-01Z'), startsAt: new Date('2026-12-01T09:00Z'), endsAt: new Date('2026-12-01T17:00Z'), scheduledMinutes: 480, excludedMinutes: 0, chargeableAmount: amount } } } });
    return { legacy, version };
  }
  const first = await request(2);
  const approval = { organizationId: organization.id, requestVersionId: first.version.id, reviewerUserId: reviewer.id, idempotencyKey: `approval-${run}` };
  await assert.rejects(prisma.$transaction(async tx => {
    await reserveUnit5Request(approval, tx);
    await tx.hrLeaveRequest.update({ where: { id: first.legacy.id }, data: { status: 'APPROVED' } });
    throw new Error('Synthetic downstream rollback');
  }, { isolationLevel: 'Serializable' }), /Synthetic downstream rollback/);
  assert.equal((await prisma.hrLeaveAccountPeriod.findUniqueOrThrow({ where: { id: period.id } })).reserved.toString(), '0');
  assert.equal(await prisma.hrLeaveLedgerEntry.count({ where: { sourceId: first.version.id } }), 0);
  assert.equal(await prisma.hrLeaveTransition.count({ where: { requestVersionId: first.version.id } }), 0);
  assert.equal(await prisma.hrAuditEvent.count({ where: { entityId: first.version.id } }), 0);
  assert.equal((await prisma.hrLeaveRequest.findUniqueOrThrow({ where: { id: first.legacy.id } })).status, 'PENDING');
  pass('approval rollback preserves legacy status, authoritative transitions, reservation projection and ledger together');
  await assert.rejects(prisma.$transaction(async tx => {
    await transitionUnit5Request({ organizationId: organization.id, requestVersionId: first.version.id, from: 'UNDER_REVIEW', to: 'REJECTED', actorUserId: reviewer.id, idempotencyKey: `reject-${run}` }, tx);
    throw new Error('Synthetic rejection rollback');
  }, { isolationLevel: 'Serializable' }), /Synthetic rejection rollback/);
  assert.equal(await prisma.hrLeaveTransition.count({ where: { requestVersionId: first.version.id } }), 0);
  pass('rejection transition and audit roll back with the owner transaction');
  await prisma.$transaction(async tx => {
    await reserveUnit5Request(approval, tx);
    await tx.hrLeaveRequest.update({ where: { id: first.legacy.id }, data: { status: 'APPROVED' } });
  }, { isolationLevel: 'Serializable' });
  const cancel = { organizationId: organization.id, requestVersionId: first.version.id, actorUserId: reviewer.id, reason: 'Synthetic cancellation', effectiveAt: new Date() };
  await assert.rejects(prisma.$transaction(async tx => {
    await cancelUnit5Leave(cancel, tx);
    throw new Error('Synthetic cancellation rollback');
  }, { isolationLevel: 'Serializable' }), /Synthetic cancellation rollback/);
  assert.equal((await prisma.hrLeaveAccountPeriod.findUniqueOrThrow({ where: { id: period.id } })).reserved.toString(), '2');
  assert.equal(await prisma.hrLeaveTransition.count({ where: { requestVersionId: first.version.id, toStatus: 'CANCELLED' } }), 0);
  await cancelUnit5Leave(cancel);
  assert.equal((await cancelUnit5Leave(cancel)).applied, false);
  const cancellationEvents = await prisma.hrLeaveTransition.findMany({ where: { requestVersionId: first.version.id, toStatus: { in: ['CANCELLATION_PENDING', 'CANCELLED'] } }, orderBy: { appendOrder: 'desc' } });
  assert.equal(cancellationEvents[0].toStatus, 'CANCELLED');
  assert(cancellationEvents[0].appendOrder! > cancellationEvents[1].appendOrder!);
  assert.equal((await prisma.hrLeaveAccountPeriod.findUniqueOrThrow({ where: { id: period.id } })).reserved.toString(), '0');
  pass('cancellation rollback and repeated cancellation preserve balances and evidence');
  const competing = await Promise.all([request(4), request(4)]);
  const concurrent = await Promise.allSettled(competing.map(item => reserveUnit5Request({ ...approval, requestVersionId: item.version.id, idempotencyKey: `approval-${item.version.id}` })));
  assert.equal(concurrent.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal((await prisma.hrLeaveAccountPeriod.findUniqueOrThrow({ where: { id: period.id } })).reserved.toString(), '4');
  pass('concurrent leave approvals cannot reserve more than five available days');
  await assert.rejects(reserveUnit5Request({ ...approval, organizationId: 'another-tenant' }));
  pass('cross-tenant leave lookup is denied');
  const historical = await request(1);
  const legacyTime = new Date('2026-01-01T00:00:00Z');
  await prisma.hrLeaveTransition.createMany({ data: [
    { requestVersionId: historical.version.id, fromStatus: 'APPROVED', toStatus: 'CANCELLATION_PENDING', appendOrder: null, createdAt: legacyTime, idempotencyKey: 'legacy-pending', correlationId: run },
    { requestVersionId: historical.version.id, fromStatus: 'CANCELLATION_PENDING', toStatus: 'CANCELLED', appendOrder: null, createdAt: legacyTime, idempotencyKey: 'legacy-cancelled', correlationId: run },
  ] });
  await assert.rejects(cancelUnit5Leave({ ...cancel, requestVersionId: historical.version.id }), /RECONCILIATION_REQUIRED/);
  assert.equal(await prisma.hrLeaveTransition.count({ where: { requestVersionId: historical.version.id, appendOrder: null } }), 2);
  pass('ambiguous legacy transition ties fail closed and retain original evidence');
  console.log(JSON.stringify({ run, passed, count: passed.length, provider: 'in-process synthetic acceptance only', target: '127.0.0.1:55439/za_mission_20261130', cleanup: 'Fixtures retained in dedicated disposable cluster; no shared records touched.' }, null, 2));
} finally { await prisma.$disconnect(); }
