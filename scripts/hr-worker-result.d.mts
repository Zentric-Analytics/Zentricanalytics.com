export type WorkerSummary = { outcome: 'unrecognized' | 'failed' | 'blocked' | 'worked' | 'idle'; counts: { inspected: number; completed: number; failed: number; blocked: number } };
export function summarizeWorkerResult(body: unknown): WorkerSummary;
