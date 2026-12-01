import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const fixtures = vi.hoisted(() => ({ deliver: vi.fn(), limit: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': '127.0.0.1' }) }));
vi.mock('@/lib/prisma', () => ({ prisma: { hrOrganization: { findUnique: async () => ({ id: 'synthetic-company-organization' }) } } }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: fixtures.limit }));
vi.mock('@/lib/hr/auth/crypto', () => ({ sealHrCredential: vi.fn() }));
vi.mock('@/lib/email', () => ({ sendHiringEmail: vi.fn() }));
vi.mock('@/lib/contact-enquiry', async original => ({ ...await original<typeof import('../src/lib/contact-enquiry')>(), deliverContactEnquiry: fixtures.deliver }));
import { submitContactEnquiry } from '../src/app/contact/actions';

const id = '7e037d01-44e2-4fd3-a789-2da279780004';
function form() {
  const data = new FormData();
  for (const [key, value] of Object.entries({ requestId: id, fullName: 'Synthetic Enquirer', workEmail: 'synthetic@example.test', phoneNumber: '', organization: '', serviceNeed: 'Software Engineering', projectBudget: 'Not sure yet', message: 'An isolated synthetic enquiry.' })) data.set(key, value);
  return data;
}
beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('CONTACT_ENQUIRY_DELIVERY_ENABLED', 'true'); vi.stubEnv('CONTACT_ENQUIRY_TO', 'support@zentricanalytics.com'); vi.stubEnv('CONTACT_ENQUIRY_FROM', 'noreply@zentricanalytics.com'); fixtures.limit.mockResolvedValue({ allowed: true }); });
afterEach(() => { vi.unstubAllEnvs(); });

it.each(['FAILED', 'HELD'])('permits only an explicit new intent after %s', async status => {
  fixtures.deliver.mockResolvedValue(status);
  expect(await submitContactEnquiry({ status: 'idle', message: '' }, form())).toMatchObject({ status: 'error', recovery: 'new-intent', requestId: id });
  expect(fixtures.deliver).toHaveBeenCalledOnce();
});
it.each(['UNCERTAIN', 'DISPATCHING'])('requires reconciliation without a fresh-intent instruction after %s', async status => {
  fixtures.deliver.mockResolvedValue(status);
  expect(await submitContactEnquiry({ status: 'idle', message: '' }, form())).toMatchObject({ status: 'error', recovery: 'reconcile', requestId: id, message: expect.stringContaining('Do not send') });
});
it('does not rotate intent for a rate-limited attempt that never claimed a receipt', async () => {
  fixtures.limit.mockResolvedValue({ allowed: false });
  expect(await submitContactEnquiry({ status: 'idle', message: '' }, form())).toMatchObject({ recovery: 'same-intent', requestId: id });
  expect(fixtures.deliver).not.toHaveBeenCalled();
});
it('keeps unavailable routing default-deny before receipt creation', async () => {
  vi.stubEnv('CONTACT_ENQUIRY_TO', '');
  expect(await submitContactEnquiry({ status: 'idle', message: '' }, form())).toMatchObject({ status: 'error', recovery: 'same-intent' });
  expect(fixtures.deliver).not.toHaveBeenCalled();
});
it('reports accepted delivery only for an accepted receipt', async () => {
  fixtures.deliver.mockResolvedValue('ACCEPTED');
  expect(await submitContactEnquiry({ status: 'idle', message: '' }, form())).toMatchObject({ status: 'success', requestId: id });
});
it('does not claim or send a receipt when live activation is absent', async () => {
  vi.stubEnv('CONTACT_ENQUIRY_DELIVERY_ENABLED', 'false');
  expect(await submitContactEnquiry({ status: 'idle', message: '' }, form())).toMatchObject({ status: 'error', recovery: 'same-intent' });
  expect(fixtures.deliver).not.toHaveBeenCalled();
});
