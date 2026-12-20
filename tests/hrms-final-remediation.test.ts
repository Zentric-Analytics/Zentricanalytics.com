import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sealHrCredential } from "../src/lib/hr/auth/crypto";
import { validateHrDocumentFile } from "../src/lib/hr/documents/validation";
import { hrEmailBody, hrEmailContent } from "../src/lib/hr/notifications/worker";
import { privilegedMfaRequired } from "../src/lib/hr/permissions/mfa-policy";

const read = (path: string) => readFileSync(path, "utf8");

describe("final HRMS remediation security behavior", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("rejects spoofed MIME metadata when leave or employee document bytes do not match", () => {
    const spoofedBytes = new TextEncoder().encode("<html><script>alert(1)</script>");
    const fakePdf = new File([spoofedBytes], "claim.pdf", { type: "application/pdf" });
    expect(() => validateHrDocumentFile(fakePdf, spoofedBytes)).toThrow("genuine PDF");
  });

  it("keeps invitation and password reset credentials in fragment links", () => {
    vi.stubEnv("AUTH_SECRET", "local-test-auth-secret-with-more-than-thirty-two-characters");
    const invitation = hrEmailBody("hr-account-invitation", { credentialEnvelope: sealHrCredential("opaque-random-single-use-token-value") }, "https://staging.example.test/");
    expect(invitation).toContain("/hr/invitation/redeem#token=");
    const body = hrEmailBody("hr-password-reset", { credentialEnvelope: sealHrCredential("synthetic-high-entropy-reset-token-value-12345678901234567890") }, "https://staging.example.test/");
    expect(body).toContain("30 minutes");
    expect(body).toContain("#token=");
    expect(body).toContain("/hr/password-reset/redeem");
    expect(body).not.toContain("verification code");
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

  it("renders the accessible 403 boundary for employee access", () => {
    const layout = read("src/app/hr/employee/layout.tsx");
    expect(layout).toContain('import { forbidden } from "next/navigation"');
    expect(read("src/app/forbidden.tsx")).toContain("Access denied · 403");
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
