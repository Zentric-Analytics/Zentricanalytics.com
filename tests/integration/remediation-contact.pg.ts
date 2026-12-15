import crypto from 'node:crypto';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from '../../src/lib/prisma';
import { deliverContactEnquiry } from '../../src/lib/contact-enquiry';
import { sealContactPayload, unsealContactPayload } from '../../src/lib/contact-crypto';
const keyEnv = { CONTACT_ENQUIRY_ENCRYPTION_KEYS: JSON.stringify({ synthetic: Buffer.alloc(32, 3).toString('base64') }), CONTACT_ENQUIRY_ACTIVE_KEY_ID: 'synthetic' };
import type { EmailEvent, EmailSendResult } from '../../src/lib/email';

beforeEach(() => {
  const url = new URL(process.env.DATABASE_URL!);
  expect([process.env.APP_ENV, url.hostname, url.port]).toEqual(['test', '127.0.0.1', '55439']);
  expect(['/za_mission_20261130', '/zentric_purge_acceptance_final', '/zentric_final_release_acceptance_20261214']).toContain(url.pathname);
});
afterAll(async () => { await prisma.$disconnect(); });
const input = { fullName: 'Synthetic Enquirer', workEmail: 'synthetic@example.test', serviceNeed: 'Software Engineering', projectBudget: 'Not sure yet', message: 'Synthetic project enquiry for isolated acceptance.' };
const store = {
  create: (data: { id: string; contentHash: string; payloadEncrypted: string; recipient: string; status: string }) => prisma.contactEnquiry.create({ data }),
  findUnique: (args: { where: { id: string } }) => prisma.contactEnquiry.findUnique(args),
  update: (args: { where: { id: string }; data: { status: string; providerMessageId?: string; failureReason?: string } }) => prisma.contactEnquiry.update(args),
};
function deps(send: (event: EmailEvent) => Promise<EmailSendResult>) { return { store, seal: (text: string) => sealContactPayload(text, keyEnv), send }; }

it('preserves the failed receipt and encrypted draft while an explicit new intent can succeed once', async () => {
  const oldId = crypto.randomUUID(), nextId = crypto.randomUUID();
  const send = vi.fn<(event: EmailEvent) => Promise<EmailSendResult>>()
    .mockResolvedValueOnce({ provider: 'resend', status: 'failed', invoked: true, failureReason: 'EMAIL_PROVIDER_RESPONSE_429' })
    .mockResolvedValue({ provider: 'resend', status: 'sent', invoked: true, providerMessageId: 'synthetic-accepted' });
  expect(await deliverContactEnquiry(deps(send), oldId, input, 'inbox@example.test')).toBe('FAILED');
  expect(await deliverContactEnquiry(deps(send), oldId, input, 'inbox@example.test')).toBe('FAILED');
  expect(send).toHaveBeenCalledOnce();
  const edited = { ...input, message: input.message + ' The draft was intentionally revised.' };
  const results = await Promise.all(Array.from({ length: 8 }, () => deliverContactEnquiry(deps(send), nextId, edited, 'inbox@example.test')));
  expect(results.every(result => ['ACCEPTED', 'DISPATCHING'].includes(result))).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  const failed = await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: oldId } });
  const accepted = await prisma.contactEnquiry.findUniqueOrThrow({ where: { id: nextId } });
  expect(failed.status).toBe('FAILED');
  expect(accepted.status).toBe('ACCEPTED');
  expect(accepted.payloadEncrypted).not.toContain(edited.message);
  expect(JSON.parse(unsealContactPayload(accepted.payloadEncrypted, keyEnv))).toEqual(edited);
});

it('never repeats an uncertain invocation even after the synthetic provider recovers', async () => {
  const id = crypto.randomUUID();
  const send = vi.fn<(event: EmailEvent) => Promise<EmailSendResult>>()
    .mockRejectedValueOnce(new Error('synthetic response lost'))
    .mockResolvedValue({ provider: 'resend', status: 'sent', invoked: true, providerMessageId: 'must-not-be-invoked' });
  expect(await deliverContactEnquiry(deps(send), id, input, 'inbox@example.test')).toBe('UNCERTAIN');
  expect(await deliverContactEnquiry(deps(send), id, input, 'inbox@example.test')).toBe('UNCERTAIN');
  await expect(deliverContactEnquiry(deps(send), id, { ...input, message: input.message + ' changed' }, 'inbox@example.test')).rejects.toThrow('CONTACT_REQUEST_CONFLICT');
  expect(send).toHaveBeenCalledOnce();
});

it('keeps durable DISPATCHING and refuses replay if PostgreSQL rejects the provider outcome', async () => {
  const id = crypto.randomUUID(), name = `contact_${crypto.randomUUID().replaceAll('-', '')}`;
  await prisma.$executeRawUnsafe(`CREATE FUNCTION public."${name}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic receipt outcome failure'; END $$`);
  const send = vi.fn<(event: EmailEvent) => Promise<EmailSendResult>>().mockResolvedValue({ provider: 'resend', status: 'sent', invoked: true, providerMessageId: 'synthetic-accepted-before-commit-fault' });
  try {
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "${name}" BEFORE UPDATE ON public."ContactEnquiry" FOR EACH ROW WHEN (OLD.id='${id}') EXECUTE FUNCTION public."${name}"()`);
    expect(await deliverContactEnquiry(deps(send), id, input, 'inbox@example.test')).toBe('UNCERTAIN');
    expect((await prisma.contactEnquiry.findUniqueOrThrow({ where: { id } })).status).toBe('DISPATCHING');
    expect(await deliverContactEnquiry(deps(send), id, input, 'inbox@example.test')).toBe('DISPATCHING');
    expect(send).toHaveBeenCalledOnce();
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${name}" ON public."ContactEnquiry"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION public."${name}"()`);
  }
});

