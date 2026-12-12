import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const { assertStagingReleaseConfiguration } = await import(new URL("../scripts/hr-staging-release.mjs", import.meta.url).href);

const staging = {
  APP_ENV: "staging", RENDER: "true", IS_PULL_REQUEST: "false",
  RENDER_SERVICE_ID: "srv-d8s6ovvavr4c73fctksg", RENDER_SERVICE_TYPE: "web",
  RENDER_GIT_REPO_SLUG: "Zentric-Analytics/Zentricanalytics.com", RENDER_GIT_BRANCH: "dev",
  APPLICATION_BASE_URL: "https://staging.zentricanalytics.com",
  HR_RELEASE_EXECUTION_CONFIRM: "apply-approved-release", HR_WORKERS_ENABLED: "false", EMAIL_PROVIDER: "console",
};

describe("single-phase staging release", () => {
  it("admits the authorized web service without a phase selector", () => {
    expect(() => assertStagingReleaseConfiguration(staging)).not.toThrow();
  });

  it.each([
    { APP_ENV: "production" }, { RENDER: undefined }, { IS_PULL_REQUEST: "true" },
    { RENDER_SERVICE_ID: "wrong-service" }, { RENDER_SERVICE_TYPE: "cron" },
    { RENDER_GIT_REPO_SLUG: "Zentric-Analytics/other" }, { RENDER_GIT_BRANCH: "main" },
    { APPLICATION_BASE_URL: "https://www.zentricanalytics.com" },
    { HR_RELEASE_EXECUTION_CONFIRM: undefined }, { MIGRATION_DATABASE_URL: "other-database" },
    { HR_WORKERS_ENABLED: "true" }, { HR_STAGING_INTAKE_FIXTURE: "{}" }, { EMAIL_PROVIDER: "resend" },
  ])("fails closed for altered identity or containment %j", overrides => {
    expect(() => assertStagingReleaseConfiguration({ ...staging, ...overrides })).toThrow();
  });

  it("starts Next directly and keeps the removed server out of the release path", () => {
    const startup = readFileSync("scripts/start-with-hr-workers.mjs", "utf8");
    const release = readFileSync("scripts/hr-release.mjs", "utf8");
    expect(existsSync("scripts/hr-staging-maintenance.mjs")).toBe(false);
    expect(startup).toContain('require.resolve("next/dist/bin/next"), "start"');
    for (const entry of [startup, release]) {
      expect(entry).not.toMatch(/HR_STAGING_RELEASE_PHASE|serveStagingMaintenance|assertStagingMaintenanceIsLive/);
    }
  });
});
