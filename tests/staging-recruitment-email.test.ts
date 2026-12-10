import { afterEach, expect, it, vi } from "vitest";

const records = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("../src/lib/prisma", () => ({
  prisma: {
    $transaction: (action: (tx: unknown) => unknown) => action({
      emailNotification: { create: records.create, update: records.update },
      auditLog: { create: records.audit },
    }),
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("records an application receipt outside the allowlist and keeps general mail fenced", async () => {
  for (const [key, value] of Object.entries({
    RENDER: "true", IS_PULL_REQUEST: "false", APP_ENV: "staging", RENDER_SERVICE_TYPE: "web",
    RENDER_SERVICE_ID: "srv-d8s6ovvavr4c73fctksg", RENDER_GIT_REPO_SLUG: "Zentric-Analytics/Zentricanalytics.com",
    RENDER_GIT_BRANCH: "dev", APPLICATION_BASE_URL: "https://staging.zentricanalytics.com",
    HR_STAGING_RELEASE_PHASE: "shared-default", HR_WORKERS_ENABLED: "false",
    STAGING_RECRUITMENT_EMAIL_ENABLED: "true", STAGING_EMAIL_RECIPIENT_ALLOWLIST: "[]",
    EMAIL_PROVIDER: "resend", RESEND_API_KEY: "synthetic-key",
  })) vi.stubEnv(key, value);
  const provider = vi.fn().mockResolvedValue(Response.json({ id: "synthetic-provider-id" }));
  vi.stubGlobal("fetch", provider);
  records.update.mockImplementation(async ({ data }) => data);
  const { sendAndRecordEmail, sendHiringEmail } = await import("../src/lib/email");
  const event = { to: "candidate@gmail.com", subject: "Application received", applicationId: "example",
    template: "application-received", body: "Receipt content" };
  await expect(sendHiringEmail(event)).resolves.toMatchObject({ status: "configuration_blocked", invoked: false });
  await expect(sendAndRecordEmail(event)).resolves.toMatchObject({ status: "sent", providerMessageId: "synthetic-provider-id" });
  expect(provider).toHaveBeenCalledExactlyOnceWith("https://api.resend.com/emails", expect.objectContaining({
    method: "POST",
    headers: expect.objectContaining({ "Idempotency-Key": expect.any(String) }),
    body: expect.stringContaining('"to":["candidate@gmail.com"]'),
  }));
  expect(records.audit).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(records.audit.mock.calls)).not.toContain("Receipt content");
});
