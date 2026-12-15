import crypto from 'node:crypto';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from '../../src/lib/prisma';
import { sendAndRecordEmail } from '../../src/lib/email';

function assertIsolatedTarget() {
  const target = new URL(process.env.DATABASE_URL ?? 'postgresql://missing/missing');
  expect([target.hostname, target.port]).toEqual(['127.0.0.1', '55439']);
  expect(['/za_mission_20261130', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214']).toContain(target.pathname);
}

beforeEach(() => {
  assertIsolatedTarget();
  // Only an in-process HTTP stub is admitted. No real provider credential exists.
  vi.stubEnv('APP_ENV', 'production');
  vi.stubEnv('EMAIL_PROVIDER', 'resend');
  vi.stubEnv('RESEND_API_KEY', 'synthetic-provider-key-not-a-credential');
  vi.stubEnv('RENDER', 'true'); vi.stubEnv('IS_PULL_REQUEST', 'false');
  vi.stubEnv('RENDER_SERVICE_ID', 'srv-d8s89fbeo5us73e7ljk0');
  vi.stubEnv('RENDER_SERVICE_TYPE', 'web');
  vi.stubEnv('RENDER_GIT_REPO_SLUG', 'Zentric-Analytics/Zentricanalytics.com');
  vi.stubEnv('RENDER_GIT_BRANCH', 'main');
  vi.stubEnv('APPLICATION_BASE_URL', 'https://www.zentricanalytics.com');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
afterAll(async () => { await prisma.$disconnect(); });

async function fixture() {
  const run = crypto.randomUUID();
  const applicant = await prisma.applicant.create({ data: { fullName: 'Synthetic Mail Fixture', email: `synthetic-${run}@example.test` } });
  const application = await prisma.jobApplication.create({ data: { applicationId: `SYNTHETIC-MAIL-${run}`, applicantId: applicant.id, roleAppliedFor: 'Synthetic fixture', status: 'Application Submitted' } });
  const event = { applicationId: application.id, to: applicant.email, template: 'application-received', subject: 'Synthetic acceptance only', body: 'Synthetic isolated mail persistence test.' };
  return { application, event };
}

async function fault(applicationId: string, operation: 'INSERT' | 'UPDATE') {
  assertIsolatedTarget();
  const name = `mission_mail_${crypto.randomUUID().replaceAll('-', '')}`;
  const literal = applicationId.replaceAll("'", "''");
  await prisma.$executeRawUnsafe(`CREATE FUNCTION public."${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic mail persistence unavailable'; END $$`);
  await prisma.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE ${operation} ON public."EmailNotification" FOR EACH ROW WHEN (NEW."applicationId" = '${literal}') EXECUTE FUNCTION public."${name}"()`);
  return async () => {
    await prisma.$executeRawUnsafe(`DROP TRIGGER "${name}" ON public."EmailNotification"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION public."${name}"()`);
  };
}

it('commits real notification and audit intent before synthetic provider acceptance', async () => {
  const { application, event } = await fixture();
  const provider = vi.fn(async () => {
    expect(await prisma.emailNotification.count({ where: { applicationId: application.id, status: 'dispatching' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { applicationId: application.id, action: 'Email dispatch intent recorded' } })).toBe(1);
    return new Response(JSON.stringify({ id: 'synthetic-accepted' }), { status: 200 });
  });
  vi.stubGlobal('fetch', provider);
  expect(await sendAndRecordEmail(event)).toMatchObject({ status: 'sent', providerMessageId: 'synthetic-accepted' });
  expect(provider).toHaveBeenCalledOnce();
  expect(await prisma.auditLog.count({ where: { applicationId: application.id } })).toBe(2);
});

it('never invokes the provider if PostgreSQL rejects the durable intent', async () => {
  const { application, event } = await fixture();
  const remove = await fault(application.id, 'INSERT');
  const provider = vi.fn(); vi.stubGlobal('fetch', provider);
  try {
    await expect(sendAndRecordEmail(event)).rejects.toThrow('synthetic mail persistence unavailable');
    expect(provider).not.toHaveBeenCalled();
    expect(await prisma.emailNotification.count({ where: { applicationId: application.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { applicationId: application.id } })).toBe(0);
  } finally { await remove(); }
});

it('retains dispatching intent and returns uncertainty when PostgreSQL rejects an accepted outcome', async () => {
  const { application, event } = await fixture();
  const remove = await fault(application.id, 'UPDATE');
  const provider = vi.fn(async () => new Response(JSON.stringify({ id: 'synthetic-accepted' }), { status: 200 }));
  vi.stubGlobal('fetch', provider);
  try {
    expect(await sendAndRecordEmail(event)).toMatchObject({ status: 'uncertain', failureReason: 'EMAIL_OUTCOME_PERSISTENCE_UNCERTAIN' });
    expect(provider).toHaveBeenCalledOnce();
    expect(await prisma.emailNotification.findFirstOrThrow({ where: { applicationId: application.id } })).toMatchObject({ status: 'dispatching', providerMessageId: null });
    expect(await prisma.auditLog.count({ where: { applicationId: application.id } })).toBe(1);
  } finally { await remove(); }
});
