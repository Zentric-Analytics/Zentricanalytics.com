import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ limit: vi.fn(), find: vi.fn() }));
vi.mock('../src/lib/rate-limit', () => ({ checkRateLimit: mocks.limit }));
vi.mock('../src/lib/prisma', () => ({ prisma: { hrUser: { findFirst: mocks.find } } }));
import { completeHrMfaLogin } from '../src/lib/hr/auth/login';
beforeEach(() => { vi.resetAllMocks(); });
it.each([0, 1])('denies MFA before reading credentials when limit %s is exhausted', async denied => {
  mocks.limit.mockImplementation(async (rule: { scope: string }) => ({ allowed: rule.scope !== (denied ? 'hr-mfa-ip' : 'hr-mfa-account') }));
  expect(await completeHrMfaLogin('tenant', 'user', 'email-hash', '123456', 'synthetic-ip')).toBeNull();
  expect(mocks.find).not.toHaveBeenCalled();
  expect(mocks.limit).toHaveBeenCalledWith(expect.objectContaining({ scope: 'hr-mfa-account', key: 'tenant:user', limit: 8 }));
});
