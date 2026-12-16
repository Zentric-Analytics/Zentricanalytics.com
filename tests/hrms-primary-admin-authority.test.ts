import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_PERMISSIONS } from "../src/lib/hr/permissions/catalog";
import { hasCurrentPrimaryAdminAuthority } from "../src/lib/hr/permissions/primary-admin";
import { effectiveHrPermissions } from "../src/lib/hr/auth/session";

describe("protected primary administrator authority", () => {
  beforeEach(() => {
    vi.stubEnv("APP_ENV", "test");
  });

  it("uses the protected designation and canonical scoped ADMIN role without requiring the ordinary permission grant", async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{ authorized: true }]) };
    await expect(hasCurrentPrimaryAdminAuthority(tx as never,
      { organizationId: "org-1", actorUserId: "primary" }, "document.verify")).resolves.toBe(true);
    const sql = (tx.$queryRaw.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(sql).toContain('u."isPrimaryAdmin"');
    expect(sql).toContain("r.key = 'ADMIN'");
    expect(sql).toContain('u."organizationId" =');
    expect(sql).not.toContain('"HrPermission"');
    expect(sql).not.toContain('p.key =');
    expect(sql).toContain("FOR SHARE OF u, ur, r");
  });

  it("fails closed when the current database identity does not meet the protected designation query", async () => {
    const tx = { $queryRaw: vi.fn().mockResolvedValue([]) };
    await expect(hasCurrentPrimaryAdminAuthority(tx as never,
      { organizationId: "org-1", actorUserId: "secondary-admin" }, "application.review")).resolves.toBe(false);
  });

  it("grants effective retained permissions only to the designated canonical ADMIN", () => {
    const ordinaryAdmin = effectiveHrPermissions({ rolePermissions: ["vacancy.view"], accessMode: "operational",
      isPrimaryAdmin: false, roles: ["ADMIN"], mfaEnabled: true, mfaSecretEncrypted: "sealed" });
    const primary = effectiveHrPermissions({ rolePermissions: [], accessMode: "operational",
      isPrimaryAdmin: true, roles: ["ADMIN"], mfaEnabled: true, mfaSecretEncrypted: "sealed" });
    expect([...ordinaryAdmin]).toEqual(["vacancy.view"]);
    expect([...primary]).toEqual([...HR_PERMISSIONS]);
  });

  it("does not elevate a non-canonical account, a preparation-only session, or an MFA-incomplete staged primary account", () => {
    expect(effectiveHrPermissions({ rolePermissions: [], accessMode: "operational", isPrimaryAdmin: true,
      roles: ["EMPLOYEE"], mfaEnabled: true, mfaSecretEncrypted: "sealed" })).toEqual(new Set());
    expect(effectiveHrPermissions({ rolePermissions: [], accessMode: "preparation", isPrimaryAdmin: true,
      roles: ["ADMIN"], mfaEnabled: true, mfaSecretEncrypted: "sealed" })).toEqual(new Set());
    vi.stubEnv("APP_ENV", "staging");
    expect(effectiveHrPermissions({ rolePermissions: [], accessMode: "operational", isPrimaryAdmin: true,
      roles: ["ADMIN"], mfaEnabled: false, mfaSecretEncrypted: "sealed" })).toEqual(new Set());
    expect(effectiveHrPermissions({ rolePermissions: [], accessMode: "operational", isPrimaryAdmin: true,
      roles: ["ADMIN"], mfaEnabled: true, mfaSecretEncrypted: null })).toEqual(new Set());
  });
});
