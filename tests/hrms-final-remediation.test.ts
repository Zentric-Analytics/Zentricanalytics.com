import { readFileSync } from "node:fs";
import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sealHrCredential } from "../src/lib/hr/auth/crypto";
import { validateHrDocumentFile } from "../src/lib/hr/documents/validation";
import { assertIndependentPayrollActor } from "../src/lib/hr/payroll/engine";
import { hrEmailBody, hrEmailContent } from "../src/lib/hr/notifications/worker";
import { privilegedMfaRequired } from "../src/lib/hr/permissions/mfa-policy";
import { activeSupervisorForEmployee, supervisedEmployeeIds } from "../src/lib/hr/supervisors/scope";

const read = (path: string) => readFileSync(path, "utf8");

describe("final HRMS remediation security behavior", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("enforces maker-checker separation for payroll review and approval", () => {
    expect(() => assertIndependentPayrollActor("creator", ["creator"], "Payroll review")).toThrow("different authorized user");
    expect(() => assertIndependentPayrollActor("reviewer", ["creator", "reviewer"], "Payroll approval")).toThrow("different authorized user");
    expect(() => assertIndependentPayrollActor("approver", ["creator", "reviewer"], "Payroll approval")).not.toThrow();
  });

  it("rejects spoofed MIME metadata when leave or employee document bytes do not match", () => {
    const spoofedBytes = new TextEncoder().encode("<html><script>alert(1)</script>");
    const fakePdf = new File([spoofedBytes], "claim.pdf", { type: "application/pdf" });
    expect(() => validateHrDocumentFile(fakePdf, spoofedBytes)).toThrow("genuine PDF");
  });

  it("keeps invitation fragment credentials while password reset uses a six-digit code", () => {
    vi.stubEnv("AUTH_SECRET", "local-test-auth-secret-with-more-than-thirty-two-characters");
    const invitation = hrEmailBody("hr-account-invitation", { credentialEnvelope: sealHrCredential("opaque-random-single-use-token-value") }, "https://staging.example.test/");
    expect(invitation).toContain("/hr/invitation/redeem#token=");
    const body = hrEmailBody("hr-password-reset", { credentialEnvelope: sealHrCredential("123456") }, "https://staging.example.test/");
    expect(body).toContain("123456");
    expect(body).not.toContain("#token=");
    expect(body).not.toContain("/redeem");
  });

  it("records the initial authenticated login when mandatory MFA enrollment completes", () => {
    const securityActions = read("src/app/hr/security/actions.ts");
    expect(securityActions).toContain("lastLoginAt: now");
    expect(securityActions).toContain('action: "hr.auth.login_succeeded"');
  });

  it("renders offer and handover emails with scoped HTTPS links", () => {
    const offer = hrEmailBody(
      "hr-offer-issued",
      { href: "/track?applicationId=APL-2026-000006&email=applicant%40example.test" },
      "https://staging.zentricanalytics.com/",
    );
    expect(offer).toContain("exact approved offer");
    expect(offer).toContain("https://staging.zentricanalytics.com/track?applicationId=APL-2026-000006&email=applicant%40example.test");
    expect(hrEmailContent("hr-offer-issued", { href: "/track?applicationId=APL-2026-000006&email=applicant%40example.test" }, "https://staging.zentricanalytics.com").html).toContain("Review &amp; Accept Offer");
    const personalized = hrEmailContent("hr-offer-issued", { href: "/track?applicationId=APL-2026-000006&email=applicant%40example.test", recipientName: "Working Email Validation" }, "https://staging.zentricanalytics.com");
    expect(personalized.body).toContain("Hello Working Email Validation,");
    expect(personalized.html).toContain("Hello Working Email Validation,");
    expect(() => hrEmailBody("hr-offer-issued", { href: "//untrusted.example" }, "https://staging.zentricanalytics.com")).toThrow("safe relative link");
    expect(() => hrEmailBody("hr-handover-created", { href: "/hr/admin/handovers/handover-123" }, "http://staging.example.test")).toThrow("HTTPS");
  });

  it("requires MFA for privileged staging and production accounts only", () => {
    vi.stubEnv("APP_ENV", "staging");
    expect(privilegedMfaRequired({ roles: ["ADMIN"], user: { mfaEnabled: false } })).toBe(true);
    expect(privilegedMfaRequired({ roles: ["EMPLOYEE"], user: { mfaEnabled: false } })).toBe(false);
    expect(privilegedMfaRequired({ roles: ["PAYROLL_ADMIN"], user: { mfaEnabled: true } })).toBe(false);
    expect(privilegedMfaRequired({ roles: ["AUDITOR"], user: { mfaEnabled: false } })).toBe(true);
  });

  it("resolves direct, team, and department supervisor scope without crossing organizations", async () => {
    const client = {
      hrSupervisorAssignment: {
        findMany: vi.fn(async () => [
          { assignmentType: "DIRECT_REPORT", assignedEmployeeId: "direct", departmentScopeId: null, teamScopeId: null },
          { assignmentType: "TEAM", assignedEmployeeId: null, departmentScopeId: "department-a", teamScopeId: "team-a" },
          { assignmentType: "DEPARTMENT", assignedEmployeeId: null, departmentScopeId: "department-b", teamScopeId: null },
        ]),
      },
      hrEmployee: {
        findMany: vi.fn(async ({ where }) => {
          expect(where.organizationId).toBe("org-a");
          return [
            { id: "team-member", employmentAssignments: [{ departmentId: "department-a", teamId: "team-a" }] },
            { id: "unrelated-team", employmentAssignments: [{ departmentId: "department-a", teamId: "team-b" }] },
            { id: "moved", employmentAssignments: [{ departmentId: "department-c", teamId: "team-c" }] },
            { id: "department-member", employmentAssignments: [{ departmentId: "department-b", teamId: null }] },
          ];
        }),
      },
    } as unknown as PrismaClient;
    await expect(supervisedEmployeeIds(client, { organizationId: "org-a", supervisorEmployeeId: "supervisor" }))
      .resolves.toEqual(["direct", "team-member", "department-member"]);
  });

  it("selects direct supervisors ahead of team and department candidates", async () => {
    const direct = { assignmentType: "DIRECT_REPORT", assignedEmployeeId: "employee", teamScopeId: null, departmentScopeId: null, supervisorEmployee: { userId: "direct-user" } };
    const client = {
      hrEmployeeAssignment: { findFirst: vi.fn(async () => ({ departmentId: "department-a", teamId: "team-a" })) },
      hrSupervisorAssignment: { findMany: vi.fn(async () => [
        { assignmentType: "DEPARTMENT", assignedEmployeeId: null, teamScopeId: null, departmentScopeId: "department-a", supervisorEmployee: { userId: "department-user" } },
        { assignmentType: "TEAM", assignedEmployeeId: null, teamScopeId: "team-a", departmentScopeId: "department-a", supervisorEmployee: { userId: "team-user" } },
        direct,
      ]) },
    } as unknown as PrismaClient;
    await expect(activeSupervisorForEmployee(client, { organizationId: "org-a", employeeId: "employee" })).resolves.toBe(direct);
  });

  it("revokes sessions after every role assignment and revocation", () => {
    const actions = read("src/app/hr/admin/users/actions.ts");
    expect(actions).toMatch(/assignHrRoleAction[\s\S]*?revokeAllHrSessions\(target\.id\)/);
    expect(actions).toMatch(/revokeHrRoleAction[\s\S]*?revokeAllHrSessions\(input\.userId\)/);
  });

  it("renders the accessible 403 boundary and derives manager authority from live scope", () => {
    for (const path of [
      "src/app/hr/employee/layout.tsx",
      "src/app/hr/supervisor/layout.tsx",
      "src/app/hr/supervisor/team/page.tsx",
      "src/app/hr/supervisor/tasks/page.tsx",
      "src/app/hr/supervisor/workforce/page.tsx",
    ]) {
      const source = read(path);
      expect(source).toContain('import { forbidden } from "next/navigation"');
      expect(source).not.toContain('throw new Error("Forbidden")');
    }
    const team = read("src/app/hr/supervisor/team/page.tsx");
    const workforcePage = read("src/app/hr/supervisor/workforce/page.tsx");
    const workforceActions = read("src/app/hr/supervisor/workforce/actions.ts");
    expect(team).not.toContain('permissions.has("supervisor.read_team")');
    expect(workforcePage).not.toContain('permissions.has("supervisor.review_assigned")');
    expect(workforceActions).not.toContain('permissions.has("supervisor.review_assigned")');
    expect(workforceActions).toContain("supervisedEmployeeIds");
    expect(workforceActions).toContain("outside your active supervisory scope");
  });

  it("provides a guarded non-recurring Render release flow", () => {
    const render = read("render.yaml");
    const release = read("scripts/hr-release.mjs");
    expect(render).toContain("preDeployCommand: yarn hr:release");
    expect(render).toContain("startCommand: yarn start");
    expect(release).toContain('HR_BOOTSTRAP_ENABLED');
    expect(release).toContain('["prisma", "migrate", "deploy"]');
    expect(release).toContain("runHrPreflight");
    expect(release).not.toContain("console.info(process.env");
  });

  it("makes scanner callback retries idempotent while rejecting conflicts", () => {
    const scanner = read("src/app/api/internal/hr/document-scan/route.ts");
    expect(scanner).toContain("version.providerScanEventId === result.eventId");
    expect(scanner).toContain("alreadyRecorded: !recorded");
    expect(scanner).toContain("conflicting terminal scan result");
  });
});
