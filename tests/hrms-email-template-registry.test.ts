import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sealHrCredential } from "../src/lib/hr/auth/crypto";
import { hrEmailContent } from "../src/lib/hr/notifications/worker";

const baseUrl = "https://staging.zentricanalytics.com";
const namedTemplates = [
  "hr-recruitment-stage-submitted", "hr-application-confirmation", "hr-application-rejected", "hr-offer-approval-rejected", "hr-new-application", "hr-interview-invitation", "hr-interview-reminder",
  "hr-interview-rescheduled", "hr-interview-cancelled", "hr-assessment-assigned", "hr-offer-issued",
  "hr-offer-reminder", "hr-offer-accepted", "hr-offer-declined", "hr-handover-created",
  "hr-document-requested", "hr-document-available", "hr-document-rejected", "hr-document-scan-attention",
  "hr-document-expiring", "hr-employee-activated",
  "hr-mfa-enrollment", "hr-vacancy-open", "hr-vacancy-approved",
  ];

describe("HR outbound email template registry", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(namedTemplates)("renders %s as branded, personalized HTML and plain text with an HTTPS CTA", (template) => {
    const result = hrEmailContent(template, { href: "/hr", recipientName: "Working Email Validation" }, baseUrl);
    expect(result.html).toContain("Zentric Analytics");
    expect(result.html).toContain('name="viewport"');
    expect(result.html).toContain("Hello Working Email Validation,");
    expect(result.html).toContain('href="https://staging.zentricanalytics.com/hr"');
    expect(result.body).toContain("Hello Working Email Validation,");
    expect(result.body).toContain("https://staging.zentricanalytics.com/hr");
    expect(result.body).not.toContain("You have a new HRMS notification");
  });

  it("renders invitation and password-reset fragment links", () => {
    vi.stubEnv("AUTH_SECRET", "email-template-registry-secret-with-at-least-thirty-two-characters");
    const invitation = hrEmailContent("hr-account-invitation", { credentialEnvelope: sealHrCredential("single-use-opaque-token"), recipientName: "Working Email Validation" }, baseUrl);
    expect(invitation.body).toContain("#token=");
    const reset = hrEmailContent("hr-password-reset", { credentialEnvelope: sealHrCredential("synthetic-high-entropy-reset-token-value-12345678901234567890"), recipientName: "Working Email Validation" }, baseUrl);
    expect(reset.body).toContain("Hello Working Email Validation,");
    expect(reset.body).toContain("30 minutes");
    expect(reset.body).toContain("#token=");
    expect(reset.body).not.toContain("verification code");
  });

  it("renders provider-issued mailbox setup links from encrypted outbox payloads", () => {
    vi.stubEnv("AUTH_SECRET", "mailbox-setup-test-secret-with-at-least-thirty-two-characters");
    const secureLink = "https://mail.example.test/setup?ticket=synthetic-one-time-ticket";
    const message = hrEmailContent("hr-mailbox-welcome", {
      companyEmail: "employee@zentricanalytics.com", loginUrl: "https://mail.example.test/",
      secureSetupEnvelope: sealHrCredential(secureLink), instructions: "Open the link and follow the provider's setup steps.",
      recipientName: "Synthetic Employee",
    }, baseUrl);
    expect(message.body).toContain("Company email: employee@zentricanalytics.com");
    expect(message.body).toContain(secureLink);
    expect(message.html).toContain('href="https://mail.example.test/setup?ticket=synthetic-one-time-ticket"');
    expect(() => hrEmailContent("hr-mailbox-welcome", {
      companyEmail: "employee@zentricanalytics.com", loginUrl: "https://mail.example.test/",
      secureSetupEnvelope: sealHrCredential("https://evil.example.test/setup?ticket=synthetic"), instructions: "Proceed to setup.",
    }, baseUrl)).toThrow("Mailbox setup URL is invalid");
  });

  it("sends temporary mailbox credential retrieval without including the credential", () => {
    vi.stubEnv("AUTH_SECRET", "mailbox-setup-test-secret-with-at-least-thirty-two-characters");
    const secret = "Synthetic-Temporary-Credential-4831";
    const message = hrEmailContent("hr-mailbox-welcome", {
      companyEmail: "employee@zentricanalytics.com", loginUrl: "https://mail.example.test/",
      handoffEnvelope: sealHrCredential("synthetic-one-time-handoff-token-that-is-at-least-forty-characters"),
      deliveryMode: "temporary", instructions: "Sign in and change the temporary credential at first use.", recipientName: "Synthetic Employee",
    }, baseUrl);
    expect(message.body).toContain("Sign in to your candidate portal first");
    expect(message.body).not.toContain(secret);
    expect(message.html).toContain("/track/mailbox-credential#handoff=");
  });

  it("fails closed for unknown identifiers and insecure origins", () => {
    expect(() => hrEmailContent("hr-unregistered-template", {}, baseUrl)).toThrow("Unknown HR email template");
    expect(() => hrEmailContent("hr-employee-activated", {}, "http://staging.example.test")).toThrow("HTTPS");
  });

  it("separates linked account invitations from employee activation and uses an explicit 403 boundary", () => {
    const activation = readFileSync("src/lib/hr/recruitment/prehire.ts", "utf8");
    const linkedAccess = readFileSync("src/lib/hr/recruitment/employee-access.ts", "utf8");
    expect(linkedAccess).toContain('key: "EMPLOYEE"');
    expect(linkedAccess).toContain('stage.stageOrder === 8');
    expect(linkedAccess).toContain('createHrInvitation(');
    expect(linkedAccess).toContain('recipient: provisioned.email');
    expect(activation).not.toContain('template: "hr-account-invitation"');
    expect(activation).toContain("userActivatedAt: userActivated ? now : null");
    expect(activation).toContain('userActivated ? "/hr/employee" : "/hr/login"');
    expect(activation).not.toContain('userActivated ? "/hr/employee" : "/hr/invitation"');
    const authorization = readFileSync("src/lib/hr/permissions/authorize.ts", "utf8");
    expect(authorization).toContain("forbidden()");
    expect(readFileSync("src/app/forbidden.tsx", "utf8")).toContain("Access denied · 403");
    expect(readFileSync("next.config.mjs", "utf8")).toContain("authInterrupts: true");
  });
});
