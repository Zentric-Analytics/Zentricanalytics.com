import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { summarizeWorkerResult } from './hr-worker-result.mjs';
import { runWorkerSweep } from "./hr-worker-sweep.mjs";
import { readStagingReleasePhase, serveStagingMaintenance, verifyStagingMaintenanceRelease } from "./hr-staging-maintenance.mjs";

try {
  if (readStagingReleasePhase(process.env) === "maintenance") {
    const release = await verifyStagingMaintenanceRelease(process.env);
    await serveStagingMaintenance(release, process.env.PORT);
    process.exit(0);
  }
} catch {
  console.error("BLOCKED staging maintenance runtime could not start or verify its source.");
  process.exit(1);
}

const port = process.env.PORT || "3000";
const intervalMs = Math.max(5_000, Number(process.env.HR_WORKER_INTERVAL_MS) || 30_000);
const initialDelayMs = Math.max(1_000, Number(process.env.HR_WORKER_INITIAL_DELAY_MS) || 10_000);
const baseUrl = `http://127.0.0.1:${port}`;

const require = createRequire(import.meta.url);
const server = spawn(process.execPath, [require.resolve("next/dist/bin/next"), "start"], {
  stdio: "inherit",
  env: process.env,
});

let running = false;
let stopped = false;
const shutdownController = new AbortController();

async function invoke(path, secret) {
  if (!secret) {
    console.warn(`[hr-worker] ${path} skipped: required secret is not configured.`);
    return;
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
    signal: AbortSignal.any([shutdownController.signal, AbortSignal.timeout(Math.min(intervalMs, 25_000))]),
  });
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return summarizeWorkerResult(await response.json());
}

async function tick() {
  if (running || stopped) return;
  running = true;
  try {
    const results = await runWorkerSweep([
      ["/api/internal/hr/outbox", process.env.EMAIL_WORKER_SECRET],
      ["/api/internal/hr/recruitment-activation", process.env.RECRUITMENT_ACTIVATION_WORKER_SECRET],
      ["/api/internal/hr/vacancy-publication", process.env.ORGANIZATION_WORKER_SECRET],
      ["/api/internal/hr/workforce-events", process.env.ORGANIZATION_WORKER_SECRET],
      ["/api/internal/hr/organization-changes", process.env.ORGANIZATION_WORKER_SECRET],
      ["/api/internal/hr/leave", process.env.ORGANIZATION_WORKER_SECRET],
      ["/api/internal/hr/time", process.env.ORGANIZATION_WORKER_SECRET],
      ["/api/internal/hr/performance", process.env.ORGANIZATION_WORKER_SECRET],
      ["/api/internal/hr/compensation", process.env.ORGANIZATION_WORKER_SECRET],
    ], invoke, () => stopped);
    for (const result of results) {
      if (result.skipped) console.warn(`[hr-worker] ${result.path} skipped: required secret is not configured; no work performed.`);
      else if (!result.ok) console.error(`[hr-worker] ${result.path} ${result.summary?.outcome ?? 'failed'}; independent jobs continued.`);
      else if (result.summary) console.info(`[hr-worker] ${result.path} ${result.summary.outcome}`, result.summary.counts);
    }
  } catch (error) {
    console.error(`[hr-worker] ${error instanceof Error ? error.message : "worker invocation failed"}`);
  } finally {
    running = false;
  }
}

const workersEnabled = process.env.HR_WORKERS_ENABLED === "true";
const initialTimer = workersEnabled ? setTimeout(() => { void tick(); }, initialDelayMs) : undefined;
const interval = workersEnabled ? setInterval(() => { void tick(); }, intervalMs) : undefined;
if (!workersEnabled) console.info("[hr-worker] in-process worker sweep is disabled.");

function shutdown(signal) {
  stopped = true;
  shutdownController.abort();
  clearTimeout(initialTimer);
  clearInterval(interval);
  if (!server.killed) server.kill(signal);
}

for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => shutdown(signal));
server.on("error", () => {
  shutdown("SIGTERM");
  console.error("[hr-worker] application server failed to start; worker scheduling stopped.");
  process.exitCode = 1;
});
server.on("exit", (code, signal) => {
  stopped = true;
  clearTimeout(initialTimer);
  clearInterval(interval);
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});

