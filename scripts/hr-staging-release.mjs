import { inspectStagingEmailConfiguration } from "../src/lib/email-runtime-policy.mjs";

export function assertStagingReleaseTarget(env) {
  if (env.APP_ENV !== "staging" || env.RENDER !== "true" || env.IS_PULL_REQUEST !== "false" ||
      env.RENDER_SERVICE_ID !== "srv-d8s6ovvavr4c73fctksg" || env.RENDER_SERVICE_TYPE !== "web" ||
      env.RENDER_GIT_REPO_SLUG !== "Zentric-Analytics/Zentricanalytics.com" || env.RENDER_GIT_BRANCH !== "dev" ||
      env.APPLICATION_BASE_URL !== "https://staging.zentricanalytics.com" || env.MIGRATION_DATABASE_URL ||
      env.HR_RELEASE_EXECUTION_CONFIRM !== "apply-approved-release") {
    throw new Error("Release requires the approved staging Render service and its private database binding.");
  }
}

export function assertStagingReleaseConfiguration(env) {
  assertStagingReleaseTarget(env);
  if (env.HR_WORKERS_ENABLED !== "false" || env.HR_STAGING_INTAKE_FIXTURE) {
    throw new Error("Release staging requires contained application services.");
  }
  if (inspectStagingEmailConfiguration(env).reasonCode) {
    throw new Error("Release staging requires valid email delivery configuration.");
  }
}
