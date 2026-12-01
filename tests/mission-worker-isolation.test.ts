import { describe, expect, it, vi } from 'vitest';
import { runWorkerSweep } from '../scripts/hr-worker-sweep.mjs';

describe('worker failure isolation', () => {
  it('continues after a timeout or rejected endpoint and retains separate secrets', async () => {
    const invoke = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(undefined);
    expect(await runWorkerSweep([['email', 'email-secret'], ['organization', 'org-secret']], invoke)).toEqual([{ path: 'email', ok: false }, { path: 'organization', ok: true }]);
    expect(invoke.mock.calls).toEqual([['email', 'email-secret'], ['organization', 'org-secret']]);
  });
  it('does not begin another job after shutdown', async () => {
    let stopped = false;
    const invoke = vi.fn(async () => { stopped = true; });
    expect(await runWorkerSweep([['one', 'synthetic'], ['two', 'synthetic']], invoke, () => stopped)).toHaveLength(1);
    expect(invoke).toHaveBeenCalledOnce();
  });
  it('reports missing credentials as skipped failures and still invokes configured jobs', async () => {
    const invoke = vi.fn(async () => {});
    expect(await runWorkerSweep([['missing', undefined], ['blank', '  '], ['configured', 'synthetic']], invoke)).toEqual([
      { path: 'missing', ok: false, skipped: true }, { path: 'blank', ok: false, skipped: true }, { path: 'configured', ok: true },
    ]);
    expect(invoke.mock.calls).toEqual([['configured', 'synthetic']]);
  });
});
