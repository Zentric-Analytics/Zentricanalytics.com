import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpaqueToken, hashOpaqueToken, normalizeHrEmail, passwordMeetsPolicy, sealHrCredential } from "../src/lib/hr/auth/crypto";
import { hrEmailContent } from "../src/lib/hr/notifications/worker";
const read = (path: string) => readFileSync(path, "utf8");
describe("HR password-reset links", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("uses 32-byte reset links with a 30-minute lifetime and resend cooldown", () => { const service = read("src/lib/hr/auth/password-reset.ts"); const token = createOpaqueToken(32); expect(token).toHaveLength(43); expect(hashOpaqueToken(token)).not.toBe(token); expect(service).toContain("RESET_LINK_TTL_SECONDS = 30 * 60"); expect(service).toContain("RESET_RESEND_COOLDOWN_SECONDS = 60"); expect(service).not.toContain("verifyPasswordResetCode"); });
  it("enforces the shared 8 to 128 character password policy", () => { expect(passwordMeetsPolicy("1234567")).toBe(false); expect(passwordMeetsPolicy("12345678")).toBe(true); expect(passwordMeetsPolicy("a".repeat(129))).toBe(false); });
  it("renders secure links, retires queued OTP messages safely and keeps completion mail token-free", () => { vi.stubEnv("AUTH_SECRET", "test-secret-that-is-longer-than-thirty-two-characters"); const token = "a".repeat(43); const email = hrEmailContent("hr-password-reset", { credentialEnvelope: sealHrCredential(token), recipientName: "Employee" }, "https://staging.zentricanalytics.com"); expect(email.html).toContain("Reset your Zentric HRMS password"); expect(email.body).toContain("30 minutes"); expect(email.body).toContain("/hr/password-reset/redeem#token="); expect(email.body).toContain(token); expect(email.body).not.toContain("verification code"); const legacy = hrEmailContent("hr-password-reset", { credentialEnvelope: sealHrCredential("654321") }, "https://staging.zentricanalytics.com"); expect(legacy.body).not.toContain("654321"); expect(legacy.body).toContain("/hr/password-reset"); const done = hrEmailContent("hr-password-reset-complete", {}, "https://staging.zentricanalytics.com"); expect(done.body).toContain("sessions were signed out"); expect(done.body).not.toMatch(/a{30,}|#token=|password=/); });
  it("configures secure scoped cookies, confirmation, and accessible redirect", () => { const actions = read("src/app/hr/password-reset/actions.ts"); const page = read("src/app/hr/password-reset/page.tsx"); expect(actions).toContain('httpOnly: true'); expect(actions).toContain('sameSite: "strict"'); expect(actions).toContain('path: "/hr/password-reset"'); expect(page).toContain('name="confirmation"'); expect(page).toContain('minLength={8}'); expect(read("src/components/HrResetRedirect.tsx")).toContain('router.replace("/hr/login")'); });
  it("validates reset links without consuming them until password submission", () => { const route = read("src/app/hr/password-reset/consume/route.ts"); const consumer = read("src/components/HrCredentialLinkConsumer.tsx"); const service = read("src/lib/hr/auth/password-reset.ts"); expect(route).toContain('status: "ACTIVE", usedAt: null, expiresAt: { gt: now }'); expect(route).toContain("Validation only: no token is consumed"); expect(consumer).toContain('history.replaceState(null, "", window.location.pathname)'); expect(service).toContain('where: { id: reset!.id, status: "ACTIVE", usedAt: null, expiresAt: { gt: now } }'); expect(read("src/app/hr/password-reset/redeem/page.tsx")).toContain('referrer: "no-referrer"'); });
  it("preserves invitation credential-link consumption", () => { expect(read("src/lib/hr/auth/invitations.ts")).toContain("sealHrCredential"); expect(read("src/app/hr/invitation/redeem/page.tsx")).toContain("HrCredentialLinkConsumer"); });
  it("uses one account rate-limit identity for email case and whitespace variants", () => {
    const organizationId = "org-a";
    const variants = ["employee@company.com", "Employee@company.com", "EMPLOYEE@COMPANY.COM", " employee@company.com", "employee@company.com "];
    const keys = variants.map((email) => `${organizationId}:${normalizeHrEmail(email)}`);
    expect(new Set(keys)).toEqual(new Set(["org-a:employee@company.com"]));

    const allowance = new Map<string, number>();
    for (const key of keys) allowance.set(key, (allowance.get(key) ?? 0) + 1);
    expect(allowance.get("org-a:employee@company.com")).toBe(variants.length);
    expect(`${organizationId}:${normalizeHrEmail("other@company.com")}`).not.toBe(keys[0]);
  });
  it("constructs the password-reset account throttle with the canonical key helper", () => {
    const actions = read("src/app/hr/password-reset/actions.ts");
    expect(actions).toContain("const normalizedEmail = normalizeHrEmail(parsed.data.email)");
    expect(actions).toContain('key: `${orgId}:${normalizedEmail}`');
    expect(actions).not.toContain('key: `${orgId}:${parsed.data.email}`');
  });
});
