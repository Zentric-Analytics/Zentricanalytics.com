import { createServer } from "node:http";
import { evaluateRuntimeEmailPolicy, permitsOpenStagingCandidateOtpDelivery } from "../src/lib/email-runtime-policy.mjs";
import { assertApprovedReleaseProvenance, readReleaseProvenance } from "./hr-release-provenance.mjs";

export const stagingMaintenancePath = "/.well-known/zentric-hrms-staging-maintenance";
export const stagingReleaseOrigin = "https://staging.zentricanalytics.com";

export function readStagingReleasePhase(env) {
  const phase = env.HR_STAGING_RELEASE_PHASE;
  if (phase === undefined) return undefined;
  if (!["maintenance", "shared-default"].includes(phase) || env.APP_ENV !== "staging" || env.RENDER !== "true"
    || env.IS_PULL_REQUEST !== "false" || env.RENDER_SERVICE_ID !== "srv-d8s6ovvavr4c73fctksg"
    || env.RENDER_SERVICE_TYPE !== "web" || env.RENDER_GIT_REPO_SLUG !== "Zentric-Analytics/Zentricanalytics.com"
    || env.RENDER_GIT_BRANCH !== "dev" || env.APPLICATION_BASE_URL !== stagingReleaseOrigin) {
    throw new Error("Release requires the exact staging Render service and an approved phase.");
  }
  return phase;
}

/** Keep the shared staging cutover contained while permitting explicitly
 * allowlisted delivery or the explicitly opted-in fresh candidate OTP transport.
 * This does not enable workers or authorize any particular message. */
export function assertSharedStagingApplicationServices(env) {
  if (readStagingReleasePhase(env) !== "shared-default" || env.MIGRATION_DATABASE_URL ||
    env.HR_WORKERS_ENABLED !== "false" || env.HR_STAGING_INTAKE_FIXTURE) {
    throw new Error("Release shared staging requires its existing connection and contained application services.");
  }
  if (env.EMAIL_PROVIDER === "console") return;
  if (env.EMAIL_PROVIDER !== "resend" || !env.RESEND_API_KEY?.trim()) {
    throw new Error("Release shared staging requires console email or configured allowlisted Resend delivery.");
  }
  if (env.STAGING_CANDIDATE_EMAIL_OTP_OPEN_RECIPIENTS === "true") {
    if (!permitsOpenStagingCandidateOtpDelivery(env)) {
      throw new Error("Release shared staging requires contained candidate OTP configuration.");
    }
    return;
  }
  let recipients;
  try {
    recipients = JSON.parse(env.STAGING_EMAIL_RECIPIENT_ALLOWLIST ?? "");
  } catch {
    throw new Error("Release shared staging requires a valid email recipient allowlist.");
  }
  if (!Array.isArray(recipients) || !recipients.some(recipient =>
    typeof recipient === "string" && !recipient.trim().toLowerCase().endsWith(".invalid") &&
    evaluateRuntimeEmailPolicy(env, recipient).decision === "ALLOW")) {
    throw new Error("Release shared staging requires a valid email recipient allowlist.");
  }
}

export async function verifyStagingMaintenanceRelease(env) {
  const commit = env.RENDER_GIT_COMMIT;
  if (readStagingReleasePhase(env) !== "maintenance" || !/^[a-f0-9]{40}$/.test(commit ?? "")) {
    throw new Error("Release requires the staging Render commit.");
  }
  const provenance = await readReleaseProvenance();
  assertApprovedReleaseProvenance(env, provenance);
  return { commit, manifestSha256: provenance.manifestSha256 };
}

export async function assertStagingMaintenanceIsLive(env, fetcher = fetch) {
  const commit = env.RENDER_GIT_COMMIT;
  if (readStagingReleasePhase(env) !== "shared-default" || !/^[a-f0-9]{40}$/.test(commit ?? "")) {
    throw new Error("Release requires the staging Render commit.");
  }
  try {
    const response = await fetcher(`${stagingReleaseOrigin}${stagingMaintenancePath}`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    const cacheControl = response.headers.get("cache-control")?.split(",").map(value => value.trim().toLowerCase());
    if (response.status !== 200 || !cacheControl?.includes("no-store")) throw new Error();
    const marker = await response.json();
    if (marker.status !== "staging-maintenance" || marker.commit !== commit) throw new Error();
  } catch {
    throw new Error("Release requires the pinned staging maintenance runtime to be live.");
  }
}

export function serveStagingMaintenance(release, port) {
  const listenPort = Number(port);
  if (!/^\d+$/.test(port ?? "") || !Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
    throw new Error("Release requires a valid service port.");
  }
  const marker = JSON.stringify({ status: "staging-maintenance", commit: release.commit });
  const unavailable = JSON.stringify({ status: "maintenance" });
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
    const isMarker = request.url === stagingMaintenancePath && ["GET", "HEAD"].includes(request.method);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.statusCode = isMarker ? 200 : 503;
    if (!isMarker) response.setHeader("Retry-After", "60");
    response.end(request.method === "HEAD" ? undefined : isMarker ? marker : unavailable);
  });

  return new Promise((resolve, reject) => {
    function shutdown() {
      server.close();
      setTimeout(() => server.closeAllConnections(), 5000).unref();
    }
    function cleanup() {
      process.off("SIGTERM", shutdown);
      process.off("SIGINT", shutdown);
    }
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
    server.once("close", () => { cleanup(); resolve(); });
    server.once("error", () => { cleanup(); reject(new Error("Release maintenance server failed.")); });
    server.listen(listenPort, "0.0.0.0");
  });
}
