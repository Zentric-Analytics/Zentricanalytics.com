import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ session: vi.fn(), access: vi.fn(), handoff: vi.fn(), notice: vi.fn(), transaction: vi.fn(), lock: vi.fn(), current: vi.fn(), employee: vi.fn(), update: vi.fn() }));
vi.mock("@/lib/candidate-session", () => ({ candidateSessionToken: m.session }));
vi.mock("@/lib/prisma", () => ({ prisma: { applicationAccessCode: { findFirst: m.access }, hrMailboxCredentialHandoff: { findFirst: m.handoff }, $transaction: m.transaction } }));

import { POST } from "@/app/track/mailbox-credential/redeem/route";
import { employeePersonalEmailDigest } from "@/lib/hr/recruitment/employee-personal-email-verification";
import { hashOpaqueToken, sealHrCredential } from "@/lib/hr/auth/crypto";
import { sha256 } from "@/lib/security";

describe("protected temporary mailbox credential retrieval", () => {
  const email = "candidate@example.test";
  const token = "synthetic-one-time-handoff-token-that-is-at-least-forty-characters";
  const password = "Synthetic-Temporary-Credential-4831";
  let payload: Record<string, unknown>;
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AUTH_SECRET = "mailbox-redeem-test-secret-with-at-least-thirty-two-characters";
    payload = { id: "handoff-1", organizationId: "org-1", employeeId: "employee-1", applicationId: "application-1", mailboxSetupRevision: 4,
      tokenHash: hashOpaqueToken(token), credentialEnvelope: sealHrCredential(password), expiresAt: new Date(Date.now() + 60_000), consumedAt: null,
      revokedAt: null, recipientEmailDigest: employeePersonalEmailDigest(email) };
    m.session.mockResolvedValue("candidate-session");
    m.access.mockResolvedValue({ applicationId: "application-1", application: { organizationId: "org-1", applicant: { email } } });
    m.handoff.mockResolvedValue({ id: "handoff-1" });
    m.notice.mockResolvedValue({ id: "outbox-1" });
    const tx = { $queryRaw: m.lock, hrMailboxCredentialHandoff: { findUnique: m.current, update: m.update }, hrEmployee: { findFirst: m.employee }, hrEmailOutbox: { findFirst: m.notice } };
    m.transaction.mockImplementation((fn: (client: typeof tx) => unknown) => fn(tx));
    m.current.mockImplementation(async () => ({ ...payload }));
    m.employee.mockResolvedValue({ mailboxSetupRevision: 4 });
    m.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => { payload = { ...payload, ...data }; return {}; });
  });

  it("releases the encrypted value once only to the matching signed-in candidate and consumes the envelope", async () => {
    const response = await POST(new Request("https://staging.example.test/track/mailbox-credential/redeem", { method: "POST", headers: { "content-type": "application/json", origin: "https://staging.example.test" }, body: JSON.stringify({ handoff: token }) }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ temporaryCredential: password });
    expect(m.access).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ verifiedSessionTokenHash: sha256("candidate-session") }) }));
    expect(payload.credentialEnvelope).toBeNull();
    expect(payload.consumedAt).toBeInstanceOf(Date);
    const replay = await POST(new Request("https://staging.example.test/track/mailbox-credential/redeem", { method: "POST", headers: { "content-type": "application/json", origin: "https://staging.example.test" }, body: JSON.stringify({ handoff: token }) }));
    expect(replay.status).toBe(410);
  });

  it("does not consume or disclose credentials before candidate authentication", async () => {
    m.session.mockResolvedValue("");
    const response = await POST(new Request("https://staging.example.test/track/mailbox-credential/redeem", { method: "POST", headers: { "content-type": "application/json", origin: "https://staging.example.test" }, body: JSON.stringify({ handoff: token }) }));
    expect(response.status).toBe(401);
    expect(m.transaction).not.toHaveBeenCalled();
    expect(payload.credentialEnvelope).toBeTruthy();
  });
});
