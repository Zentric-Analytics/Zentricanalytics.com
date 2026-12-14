import { describe, expect, it } from "vitest";
import { getStagingMaintenanceResponse } from "@/lib/staging-maintenance";

describe("staging maintenance write fence", () => {
  it("does not affect requests when maintenance is disabled", () => {
    expect(getStagingMaintenanceResponse("/hr/admin", "GET", "staging", undefined)).toBeNull();
    expect(getStagingMaintenanceResponse("/api/hr/session/rotate", "POST", "staging", "false")).toBeNull();
  });

  it("never enables the staging maintenance response outside staging", () => {
    expect(getStagingMaintenanceResponse("/hr/admin", "GET", "production", "true")).toBeNull();
    expect(getStagingMaintenanceResponse("/hr/admin", "GET", undefined, "true")).toBeNull();
  });

  it("serves a non-cacheable maintenance page for browser routes", () => {
    const response = getStagingMaintenanceResponse("/careers", "GET", "staging", "true");
    expect(response?.status).toBe(503);
    expect(response?.contentType).toContain("text/html");
    expect(response?.body).toContain("scheduled maintenance");
  });

  it("blocks API and all non-GET writes while preserving read-only health checks", () => {
    const api = getStagingMaintenanceResponse("/api/hr/session/rotate", "POST", "staging", "true");
    const action = getStagingMaintenanceResponse("/hr/admin/vacancies", "POST", "staging", "true");
    expect(api?.status).toBe(503);
    expect(JSON.parse(api!.body).error).toContain("scheduled maintenance");
    expect(action?.status).toBe(503);
    expect(getStagingMaintenanceResponse("/api/health/live", "GET", "staging", "true")).toBeNull();
    expect(getStagingMaintenanceResponse("/api/health/ready", "GET", "staging", "true")).toBeNull();
    expect(getStagingMaintenanceResponse("/api/health/ready", "POST", "staging", "true")?.status).toBe(503);
  });
});
