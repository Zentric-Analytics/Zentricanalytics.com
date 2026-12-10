import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const maintenancePath = '../scripts/hr-staging-maintenance.mjs';
const provenancePath = '../scripts/hr-release-provenance.mjs';
const execute = promisify(execFile);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const commit = 'a'.repeat(40);
const otherCommit = 'b'.repeat(40);
const markerPath = '/.well-known/zentric-hrms-staging-maintenance';
const stagingOrigin = 'https://staging.zentricanalytics.com';
const marker = { status: 'staging-maintenance', commit };
const renderStaging = {
  NODE_ENV: 'production',
  APP_ENV: 'staging',
  RENDER: 'true',
  IS_PULL_REQUEST: 'false',
  RENDER_SERVICE_ID: 'srv-d8s6ovvavr4c73fctksg',
  RENDER_SERVICE_TYPE: 'web',
  RENDER_GIT_REPO_SLUG: 'Zentric-Analytics/Zentricanalytics.com',
  RENDER_GIT_BRANCH: 'dev',
  APPLICATION_BASE_URL: stagingOrigin,
  RENDER_GIT_COMMIT: commit,
  HR_RELEASE_SOURCE_SHA: commit,
  HR_STAGING_RELEASE_PHASE: 'maintenance',
} satisfies NodeJS.ProcessEnv;
const sharedDefault = { ...renderStaging, HR_STAGING_RELEASE_PHASE: 'shared-default' };

const {
  assertSharedStagingApplicationServices,
  assertStagingMaintenanceIsLive,
  readStagingReleasePhase,
  serveStagingMaintenance,
  stagingMaintenancePath,
  stagingReleaseOrigin,
  verifyStagingMaintenanceRelease,
} = await import(maintenancePath) as {
  assertSharedStagingApplicationServices(env: NodeJS.ProcessEnv): void;
  assertStagingMaintenanceIsLive(env: NodeJS.ProcessEnv, fetcher: typeof fetch): Promise<void>;
  readStagingReleasePhase(env: NodeJS.ProcessEnv): 'maintenance' | 'shared-default' | undefined;
  serveStagingMaintenance(release: { commit: string }, port: string): Promise<void>;
  stagingMaintenancePath: string;
  stagingReleaseOrigin: string;
  verifyStagingMaintenanceRelease(env: NodeJS.ProcessEnv): Promise<{ commit: string; manifestSha256: string }>;
};

describe('staging release phases', () => {
  it('recognizes only explicitly scoped phases and preserves the unset default', () => {
    expect(readStagingReleasePhase({ NODE_ENV: 'production', APP_ENV: 'production' })).toBeUndefined();
    expect(readStagingReleasePhase(renderStaging)).toBe('maintenance');
    expect(readStagingReleasePhase(sharedDefault)).toBe('shared-default');
  });

  it.each([
    { APP_ENV: 'production' },
    { RENDER: undefined },
    { IS_PULL_REQUEST: 'true' },
    { IS_PULL_REQUEST: undefined },
    { RENDER_SERVICE_ID: 'srv-d8s89fbeo5us73e7ljk0' },
    { RENDER_SERVICE_TYPE: 'cron' },
    { RENDER_GIT_REPO_SLUG: 'Zentric-Analytics/other' },
    { RENDER_GIT_BRANCH: 'main' },
    { APPLICATION_BASE_URL: 'https://staging.zentricanalytics.com/apply' },
  ])('rejects conflicting Render identity %j for both phases', scope => {
    expect(() => readStagingReleasePhase({ ...renderStaging, ...scope })).toThrow(/exact staging Render service/);
    expect(() => readStagingReleasePhase({ ...sharedDefault, ...scope })).toThrow(/exact staging Render service/);
  });

  it.each(['', 'migrate', 'Maintenance'])('rejects invalid phase %j', phase => {
    expect(() => readStagingReleasePhase({ ...renderStaging, HR_STAGING_RELEASE_PHASE: phase })).toThrow();
  });
});

describe('shared staging application service admission', () => {
  const consoleOnly = { ...sharedDefault, EMAIL_PROVIDER: 'console', HR_WORKERS_ENABLED: 'false' };
  const resend = { ...consoleOnly, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'synthetic-test-key',
    STAGING_EMAIL_RECIPIENT_ALLOWLIST: JSON.stringify(['test@example.com']) };

  it('preserves console-only releases and admits scoped, allowlisted Resend', () => {
    expect(() => assertSharedStagingApplicationServices(consoleOnly)).not.toThrow();
    expect(() => assertSharedStagingApplicationServices(resend)).not.toThrow();
  });

  it('requires separate recruitment admission when the general list is empty, even with open OTP', () => {
    const open = { ...resend, STAGING_EMAIL_RECIPIENT_ALLOWLIST: '[]', STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS: 'true', AUTH_SECRET: 'offline-auth-secret-1234567890123456' };
    expect(() => assertSharedStagingApplicationServices(open)).toThrow();
    expect(() => assertSharedStagingApplicationServices({ ...open, STAGING_RECRUITMENT_EMAIL_ENABLED: 'true' })).not.toThrow();
    expect(() => assertSharedStagingApplicationServices({ ...open, STAGING_RECRUITMENT_EMAIL_ENABLED: 'true',
      STAGING_EMAIL_RECIPIENT_ALLOWLIST: 'invalid' })).toThrow();
    for (const override of [{ HR_WORKERS_ENABLED: 'true' }, { HR_STAGING_INTAKE_FIXTURE: '{}' }, { RESEND_API_KEY: '' }, { AUTH_SECRET: 'short' }, { STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS: 'false' }]) {
      expect(() => assertSharedStagingApplicationServices({ ...open, ...override })).toThrow();
    }
  });
  it.each([
    { EMAIL_PROVIDER: undefined }, { EMAIL_PROVIDER: 'smtp' },
    { RESEND_API_KEY: undefined }, { RESEND_API_KEY: ' ' },
    { EMAIL_FROM_CAREERS: 'wrong@example.com' },
    { STAGING_EMAIL_RECIPIENT_ALLOWLIST: undefined },
    { STAGING_EMAIL_RECIPIENT_ALLOWLIST: 'not-json' },
    { STAGING_EMAIL_RECIPIENT_ALLOWLIST: '[]' },
    { STAGING_EMAIL_RECIPIENT_ALLOWLIST: '["test@example.invalid"]' },
    { STAGING_EMAIL_RECIPIENT_ALLOWLIST: '["test@example.com","not-an-email"]' },
    { STAGING_EMAIL_RECIPIENT_ALLOWLIST: '{"test@example.com":true}' },
    { HR_WORKERS_ENABLED: 'true' }, { HR_WORKERS_ENABLED: undefined },
    { MIGRATION_DATABASE_URL: 'synthetic-independent-connection' },
    { HR_STAGING_INTAKE_FIXTURE: '{}' },
    { HR_STAGING_RELEASE_PHASE: 'maintenance' },
    { APP_ENV: 'production' }, { IS_PULL_REQUEST: 'true' },
    { RENDER_SERVICE_ID: 'srv-d8s89fbeo5us73e7ljk0' },
    { RENDER_GIT_BRANCH: 'main' },
  ])('rejects uncontained or incorrectly configured delivery %j', override => {
    expect(() => assertSharedStagingApplicationServices({ ...resend, ...override })).toThrow();
  });
});

describe('maintenance release provenance', () => {
  let approved: NodeJS.ProcessEnv;

  beforeAll(async () => {
    const { readReleaseProvenance } = await import(provenancePath) as {
      readReleaseProvenance(): Promise<{ manifestSha256: string }>;
    };
    const { manifestSha256 } = await readReleaseProvenance();
    approved = { ...renderStaging, HR_RELEASE_MANIFEST_SHA256: manifestSha256 };
  });

  it('starts the pre-deploy check with deliberately unusable database settings', async () => {
    const unusableDatabaseUrl = 'synthetic-unusable-database-setting';
    const { stdout, stderr } = await execute(process.execPath, ['scripts/hr-release.mjs'], {
      cwd: repoRoot,
      env: {
        ...process.env, ...approved, HR_BUILD_SOURCE_SHA: '', DATABASE_URL: unusableDatabaseUrl,
        MIGRATION_DATABASE_URL: undefined, HR_RELEASE_EXECUTION_CONFIRM: undefined,
      },
      timeout: 12_000,
    });
    expect(stdout).toContain(`PASS staging maintenance release ${commit} with manifest ${approved.HR_RELEASE_MANIFEST_SHA256}`);
    expect(stdout + stderr).not.toContain(unusableDatabaseUrl);
  }, 15_000);

  it.each([
    [{ RENDER_GIT_COMMIT: undefined, HR_BUILD_SOURCE_SHA: commit }, /staging Render commit/],
    [{ RENDER_GIT_COMMIT: 'abcdef' }, /staging Render commit/],
    [{ RENDER_GIT_COMMIT: otherCommit }, /revision does not match/],
    [{ HR_BUILD_SOURCE_SHA: otherCommit }, /revision does not match/],
    [{ HR_RELEASE_MANIFEST_SHA256: 'f'.repeat(64) }, /manifest does not match/],
  ] as const)('rejects missing or inconsistent artifact proof %j', async (override, message) => {
    await expect(verifyStagingMaintenanceRelease({ ...approved, ...override })).rejects.toThrow(message);
  });
});

describe('live maintenance observation', () => {
  it('fetches only the pinned canonical marker with redirect and cache disabled', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(marker, { headers: { 'Cache-Control': 'no-store' } }));
    await expect(assertStagingMaintenanceIsLive(sharedDefault, fetcher)).resolves.toBeUndefined();
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${stagingOrigin}${markerPath}`, {
      cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal),
    });
  });

  it.each([
    [200, 'no-store', { ...marker, commit: otherCommit }],
    [200, 'no-store', { ...marker, status: 'ready' }],
    [200, 'no-cache', marker],
    [302, 'no-store', marker],
    [503, 'no-store', marker],
  ] as const)('rejects an unsuitable maintenance response (%s / %s / %j)', async (status, cache, body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body, { status, headers: { 'Cache-Control': cache } }));
    await expect(assertStagingMaintenanceIsLive(sharedDefault, fetcher)).rejects.toThrow(/maintenance runtime to be live/);
  });

  it('refuses to fetch when the phase or commit is invalid', async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(assertStagingMaintenanceIsLive(renderStaging, fetcher)).rejects.toThrow();
    await expect(assertStagingMaintenanceIsLive({ ...sharedDefault, RENDER_GIT_COMMIT: undefined }, fetcher)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

it('only serves the noncached maintenance marker and shuts down gracefully', async () => {
  expect(stagingMaintenancePath).toBe(markerPath);
  expect(stagingReleaseOrigin).toBe(stagingOrigin);
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address() as AddressInfo;
  await new Promise<void>(resolve => reservation.close(() => resolve()));

  const priorListeners = process.listeners('SIGTERM');
  const lifetime = serveStagingMaintenance({ commit }, String(port));
  const shutdown = process.listeners('SIGTERM').find(listener => !priorListeners.includes(listener));
  const origin = `http://127.0.0.1:${port}`;
  try {
    const response = await fetch(origin + markerPath);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual(marker);
    const head = await fetch(origin + markerPath, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    for (const [path, method] of [
      ['/', 'GET'], [markerPath + '?test=1', 'GET'], [markerPath, 'POST'], ['/api/internal/hr/outbox', 'POST'],
    ]) {
      const unavailable = await fetch(origin + path, { method });
      expect(unavailable.status).toBe(503);
      expect(unavailable.headers.get('cache-control')).toBe('no-store');
      expect(await unavailable.json()).toEqual({ status: 'maintenance' });
    }
  } finally {
    shutdown?.('SIGTERM');
    await lifetime;
  }
  expect(shutdown).toBeDefined();
  expect(process.listeners('SIGTERM')).toEqual(priorListeners);
  await expect(fetch(origin + markerPath)).rejects.toThrow();
});
