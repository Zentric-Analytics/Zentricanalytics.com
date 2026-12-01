import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../next.config.mjs';

afterEach(() => vi.unstubAllEnvs());

describe('development hydration security boundary', () => {
  it.each(['production', 'test'] as const)('keeps eval blocked in %s', async mode => {
    vi.stubEnv('NODE_ENV', mode);
    const headers = await config.headers();
    const policy = headers[0].headers.find(header => header.key === 'Content-Security-Policy')!.value;
    expect(policy).not.toContain("'unsafe-eval'");
    expect(policy).toContain("object-src 'none'; frame-ancestors 'none'; form-action 'self'");
  });
  it('allows the Next development refresh runtime', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const headers = await config.headers();
    expect(headers[0].headers.find(header => header.key === 'Content-Security-Policy')!.value).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
  });
});
