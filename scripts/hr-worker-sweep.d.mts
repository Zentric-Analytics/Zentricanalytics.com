import type { WorkerSummary } from './hr-worker-result.mjs';
export function runWorkerSweep(jobs: Array<[string, string | undefined]>, invoke: (path: string, secret: string | undefined) => Promise<void | WorkerSummary>, shouldStop?: () => boolean): Promise<Array<{ path: string; ok: boolean; skipped?: boolean; summary?: WorkerSummary }>>;
