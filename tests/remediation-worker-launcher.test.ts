import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
let child: EventEmitter & { killed: boolean; kill: ReturnType<typeof vi.fn> };
let original: { SIGINT: NodeJS.SignalsListener[]; SIGTERM: NodeJS.SignalsListener[] };
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers();
  original = { SIGINT: process.listeners('SIGINT'), SIGTERM: process.listeners('SIGTERM') };
  child = Object.assign(new EventEmitter(), { killed: false, kill: vi.fn(() => { child.killed = true; return true; }) });
  mocks.spawn.mockReturnValue(child);
  vi.stubEnv('HR_WORKER_INTERVAL_MS', '5000'); vi.stubEnv('HR_WORKER_INITIAL_DELAY_MS', '1000');
  vi.stubEnv('HR_WORKERS_ENABLED', 'true');
  vi.stubEnv('EMAIL_WORKER_SECRET', 'synthetic-email'); vi.stubEnv('ORGANIZATION_WORKER_SECRET', 'synthetic-organization');
  vi.stubEnv('RECRUITMENT_ACTIVATION_WORKER_SECRET', 'synthetic-activation');
});
afterEach(() => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    for (const listener of process.listeners(signal)) if (!original[signal].includes(listener)) process.removeListener(signal, listener);
  }
  process.exitCode = 0;
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});
async function start() { const modulePath = '../scripts/start-with-hr-workers.mjs'; await import(modulePath); }
it('does not invoke internal jobs when the worker sweep is disabled', async () => {
  vi.stubEnv('HR_WORKERS_ENABLED', 'false');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await start();
  await vi.advanceTimersByTimeAsync(30000);
  expect(mocks.spawn).toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
it('starts Next through Node, prevents overlap, and aborts the in-flight request on shutdown', async () => {
  const fetch = vi.fn((_url: string, options: RequestInit) => new Promise<Response>((_resolve, reject) => options.signal!.addEventListener('abort', () => reject(new Error('synthetic shutdown')), { once: true })));
  vi.stubGlobal('fetch', fetch);
  await start();
  expect(mocks.spawn.mock.calls[0][0]).toBe(process.execPath);
  expect(mocks.spawn.mock.calls[0][1][0]).toMatch(/next[\\/]dist[\\/]bin[\\/]next$/);
  await vi.advanceTimersByTimeAsync(11000);
  expect(fetch).toHaveBeenCalledOnce();
  const signal = fetch.mock.calls[0][1].signal!;
  const shutdown = process.listeners('SIGTERM').find(listener => !original.SIGTERM.includes(listener))!;
  shutdown('SIGTERM');
  await vi.advanceTimersByTimeAsync(30000);
  expect(signal.aborted).toBe(true);
  expect(fetch).toHaveBeenCalledOnce();
  expect(child.kill).toHaveBeenCalledWith('SIGTERM');
});
it('stops scheduling if the application server cannot start', async () => {
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await start(); child.emit('error', new Error('synthetic spawn failure'));
  await vi.advanceTimersByTimeAsync(30000);
  expect(fetch).not.toHaveBeenCalled(); expect(process.exitCode).toBe(1);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('failed to start'));
});
it('uses a bounded timeout signal and continues unrelated jobs after it aborts', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal).mockReturnValueOnce(deadline.signal);
  const fetch = vi.fn<(_url: string, options: RequestInit) => Promise<Response>>(async () => new Response('{"jobs":0,"completed":0,"results":[]}', { status: 200 }));
  // Override only the first invocation; all independent jobs then succeed.
  fetch.mockImplementationOnce((_url, options) => new Promise<Response>((_resolve, reject) => options.signal!.addEventListener('abort', () => reject(new Error('synthetic timeout')), { once: true })));
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', fetch); await start();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledOnce(); expect(timeout).toHaveBeenCalledWith(5000);
  deadline.abort(); await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(7);
  expect(fetch.mock.calls.some(([url]) => String(url).includes("/performance"))).toBe(false);
  expect(error).toHaveBeenCalledWith(expect.stringContaining('independent jobs continued'));
});
