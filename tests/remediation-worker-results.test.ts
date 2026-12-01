import { expect, it } from 'vitest';
import { summarizeWorkerResult } from '../scripts/hr-worker-result.mjs';
import { runWorkerSweep } from '../scripts/hr-worker-sweep.mjs';
it.each([[], { jobs: 0, completed: 0, results: [] }, { claimed:0, delivered:0, failed:0, abandoned:0, held:0, blocked:0 }])('reports genuine no-work responses as idle', body => {
  expect(summarizeWorkerResult(body).outcome).toBe('idle');
});
it('distinguishes processed work, holds and failures without disclosing row IDs or reasons', () => {
  expect(summarizeWorkerResult({ inspected: 2, published: 2, blocked: 0 }).outcome).toBe('worked');
  expect(summarizeWorkerResult({ results: [{ id:'synthetic-private-id', status:'BLOCKED', reason:'private reason' }] }).outcome).toBe('blocked');
  const result = summarizeWorkerResult({ jobs: 1, completed: 0, results: [{ id:'synthetic-private-id', status:'FAILED', reason:'private reason' }] });
  expect(result.outcome).toBe('failed'); expect(JSON.stringify(result)).not.toContain('private');
});
it.each([{}, null, { jobs: -1 }, { completed: '1' }, { results: [{ status:'UNKNOWN' }] }, { results: new Array(1001) }])('refuses unrecognized or invalid business summaries', body => {
  expect(summarizeWorkerResult(body).outcome).toBe('unrecognized');
});
it('does not treat HTTP200 business failure as success and continues unrelated work', async () => {
  let calls = 0;
  const result = await runWorkerSweep([['first','synthetic'],['second','synthetic']], async () => summarizeWorkerResult(calls++ === 0 ? { failed: 1 } : []));
  expect(result.map(row => row.ok)).toEqual([false,true]);
});
