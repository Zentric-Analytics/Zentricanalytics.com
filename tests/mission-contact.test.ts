import { describe, expect, it, vi } from 'vitest';
import { contactInput, deliverContactEnquiry } from '../src/lib/contact-enquiry';
import { resolveEmailSender } from '../src/lib/email-senders';

const data = { fullName: 'Synthetic Tester', workEmail: 'tester@example.invalid', phoneNumber: '', organization: '', serviceNeed: 'Software Engineering', projectBudget: 'Not sure yet', message: 'Synthetic project enquiry only.' };
function fixture() {
  const rows = new Map<string, { id: string; status: string; contentHash: string }>();
  const store = {
    create: vi.fn(async (input: { id: string; status: string; contentHash: string }) => { if (rows.has(input.id)) throw { code: 'P2002' }; rows.set(input.id, { ...input }); return input; }),
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: { status: string } }) => { const row = { ...rows.get(where.id)!, ...data }; rows.set(where.id, row); return row; }),
  };
  const send = vi.fn().mockResolvedValue({ provider: 'resend', status: 'sent', invoked: true, providerMessageId: 'synthetic-id' });
  return { store, send, seal: (text: string) => `encrypted:${text.length}` };
}
const id = 'c935445f-6c47-4578-b4c0-18da8bde681a';
describe('contact delivery receipts', () => {
  it('persists encrypted intent before provider acceptance and sends once for concurrent requests', async () => {
    const deps = fixture();
    const results = await Promise.all([deliverContactEnquiry(deps, id, data, 'owned@example.invalid'), deliverContactEnquiry(deps, id, data, 'owned@example.invalid')]);
    expect(results).toContain('ACCEPTED'); expect(deps.send).toHaveBeenCalledOnce();
    expect(deps.store.create.mock.invocationCallOrder[0]).toBeLessThan(deps.send.mock.invocationCallOrder[0]);
    expect(deps.store.create.mock.calls[0][0]).not.toHaveProperty('message');
    expect(await deliverContactEnquiry(deps, id, data, 'owned@example.invalid')).toBe('ACCEPTED');
    expect(deps.send).toHaveBeenCalledOnce();
  });
  it('rejects conflicting duplicate payloads', async () => {
    const deps = fixture(); await deliverContactEnquiry(deps, id, data, 'owned@example.invalid');
    await expect(deliverContactEnquiry(deps, id, { ...data, message: 'Different enquiry content.' }, 'owned@example.invalid')).rejects.toThrow('CONTACT_REQUEST_CONFLICT');
    expect(deps.send).toHaveBeenCalledOnce();
  });
  it.each(['failed', 'uncertain', 'held', 'simulated', 'configuration_blocked'])('does not report %s as delivery or replay it', async status => {
    const deps = fixture(); deps.send.mockResolvedValue({ provider: 'resend', status });
    expect(await deliverContactEnquiry(deps, id, data, 'owned@example.invalid')).not.toBe('ACCEPTED');
    await deliverContactEnquiry(deps, id, data, 'owned@example.invalid'); expect(deps.send).toHaveBeenCalledOnce();
  });
  it('does not send if persistence fails and preserves uncertainty if outcome persistence fails', async () => {
    const deps = fixture(); deps.store.create.mockRejectedValueOnce(new Error('DB unavailable'));
    await expect(deliverContactEnquiry(deps, id, data, 'owned@example.invalid')).rejects.toThrow(); expect(deps.send).not.toHaveBeenCalled();
    deps.store.update.mockRejectedValueOnce(new Error('DB lost'));
    expect(await deliverContactEnquiry(deps, id, data, 'owned@example.invalid')).toBe('UNCERTAIN');
    expect(await deliverContactEnquiry(deps, id, data, 'owned@example.invalid')).toBe('DISPATCHING'); expect(deps.send).toHaveBeenCalledOnce();
  });
  it('bounds invalid input and requires an explicitly configured sender', () => {
    expect(contactInput.safeParse({ ...data, message: 'x'.repeat(10001) }).success).toBe(false);
    expect(contactInput.safeParse({ ...data, workEmail: 'bad' }).success).toBe(false);
    expect(() => resolveEmailSender('contact-enquiry', { NODE_ENV: 'test' })).toThrow();
    expect(resolveEmailSender('contact-enquiry', { NODE_ENV: 'test', CONTACT_ENQUIRY_FROM: 'test-owned@zentricanalytics.com' }).category).toBe('contact');
  });
});
