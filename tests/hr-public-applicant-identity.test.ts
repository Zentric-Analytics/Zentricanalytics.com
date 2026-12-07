import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    hrVacancy: { findFirst: vi.fn() }, jobApplication: { findFirst: vi.fn() },
    hrFinalHiringOwner: { findUnique: vi.fn() }, hrCandidateIntakePolicy: { findMany: vi.fn() },
    hrCandidateIdentityClaim: { findFirst: vi.fn() }, hrHiringTeamMember: { findFirst: vi.fn() },
    hrUser: { findFirst: vi.fn() }, $transaction: vi.fn(),
  },
  intakeToken: vi.fn(), save: vi.fn(), remove: vi.fn(), audit: vi.fn(), enqueue: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(path); } }));
vi.mock("@/lib/hiring", () => ({
  initialApplicationSchema: { safeParse: (data: unknown) => ({ success: true, data }) },
  toStage1SubmissionPayload: (data: unknown) => data,
}));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock(import("@/lib/storage"), async importOriginal => ({
  ...await importOriginal(), savePrivateUpload: mocks.save, deletePrivateUpload: mocks.remove,
}));
vi.mock("@/lib/workflow", () => ({
  createApplicationWithRetry: (action: (id: string) => unknown) => action("application-public-id"),
  createStageRows: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/candidate-intake-session", () => ({ candidateIntakeSessionToken: mocks.intakeToken }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: mocks.audit }));
vi.mock("@/lib/hr/notifications/outbox", () => ({ enqueueHrEmail: mocks.enqueue }));

import { submitStage1Application } from "@/app/apply/actions";
import { PrivateUploadContentError } from "@/lib/private-upload-validation";
import { sha256 } from "@/lib/security";

const applicant = Object.freeze({ id: "applicant", organizationId: "tenant", firstName: "Original", lastName: "Candidate", email: "candidate@example.invalid" });
const intakeToken = "a".repeat(64);
const vacancy = {
  id: "vacancy", organizationId: "tenant", status: "OPEN", vacancyNumber: "VAC-2026-000001", title: "Fictional vacancy",
  hiringTeamId: "team", publishedAt: new Date("2026-01-01T00:00:00Z"), careersVisible: true,
  opensAt: null, applicationDeadline: null, filledOpenings: 0, numberOfOpenings: 1, applicationLimit: null,
};
const reviewer = { id: "reviewer", email: "reviewer@example.invalid" };
const policy = { id: "policy", identityMode: "SYNTHETIC_PRIOR_PROOF", activeApplicationMode: "ONE_ACTIVE_PER_VACANCY", approvedByUserId: "owner", ownerRevision: 1 };
const claim = { id: "claim", identity: { id: "identity", applicantId: applicant.id, organizationId: "tenant",
  proofReference: "SYNTHETIC_M2:original-applicant", policyId: policy.id, applicant } };
const applicationReference = `APL-${new Date().getUTCFullYear()}-000001`;
const upload = { storageKey: "fixture", provider: "fixture" };
const unavailable = { ok: false, message: expect.stringContaining("Applications cannot be accepted for this vacancy"), fieldErrors: {} };

function transaction() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: vacancy.id }]),
    hrVacancy: { findFirstOrThrow: vi.fn().mockResolvedValue(vacancy) },
    hrFinalHiringOwner: { findUnique: vi.fn().mockResolvedValue({ userId: "owner", revision: 1 }) },
    hrCandidateIntakePolicy: { findMany: vi.fn().mockResolvedValue([policy]) },
    hrCandidateIdentityClaim: { findFirst: vi.fn().mockResolvedValue(claim) },
    hrHiringTeamMember: { findFirst: vi.fn().mockResolvedValue({ user: reviewer }) },
    hrUser: { findFirst: vi.fn().mockResolvedValue({ id: "owner" }) },
    applicant: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    hrRecruitmentGlobalNumberSequence: { upsert: vi.fn().mockResolvedValue({ lastValue: 1n }) },
    jobApplication: {
      findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "application", applicationId: "application-public-id", applicationReference }),
    },
    hiringStage: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "stage" }), update: vi.fn() },
    stageSubmission: { create: vi.fn().mockResolvedValue({ id: "submission" }) },
    uploadedDocument: { create: vi.fn().mockResolvedValue({ id: "document" }) },
    applicantDocument: { create: vi.fn() }, electronicSignature: { create: vi.fn() }, auditLog: { create: vi.fn() },
    hrApplicationStageHistory: { create: vi.fn() }, hrApplicationReviewTask: { create: vi.fn() },
  };
}

function submit(fields: Record<string, string> = {}, cv = new File(["fictional"], "synthetic.pdf", { type: "application/pdf" })) {
  const data = new FormData();
  const { firstName, lastName, email } = applicant;
  Object.entries({ vacancySlug: "fictional", submissionKey: "fictional-submission-key", firstName, lastName, email,
    signatureName: `${firstName} ${lastName}`, ...fields }).forEach(([key, value]) => data.set(key, value));
  data.set("cv", cv);
  return submitStage1Application({ ok: false, message: "", values: {}, fieldErrors: {} }, data);
}

let tx: ReturnType<typeof transaction>;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MISSION2_DISPOSABLE", "1");
  vi.stubEnv("APP_ENV", "test");
  vi.stubEnv("APP_BASE_URL", "http://127.0.0.1:3186");
  vi.stubEnv("DATABASE_URL", "postgresql://zentric_m2_app@127.0.0.1:55448/zentric_m2_acceptance");
  tx = transaction();
  mocks.prisma.$transaction.mockImplementation(action => action(tx));
  mocks.prisma.hrVacancy.findFirst.mockResolvedValue(vacancy);
  mocks.prisma.hrCandidateIdentityClaim.findFirst.mockResolvedValue(claim);
  mocks.prisma.hrCandidateIntakePolicy.findMany.mockResolvedValue([policy]);
  mocks.prisma.hrFinalHiringOwner.findUnique.mockResolvedValue({ userId: "owner", revision: 1 });
  mocks.prisma.hrUser.findFirst.mockResolvedValue({ id: "owner" });
  mocks.prisma.hrHiringTeamMember.findFirst.mockResolvedValue({ user: reviewer });
  mocks.prisma.jobApplication.findFirst.mockResolvedValue(null);
  mocks.intakeToken.mockResolvedValue(intakeToken);
  mocks.save.mockResolvedValue(upload);
});
afterEach(() => vi.unstubAllEnvs());

it("returns actionable file feedback before records or notices are created", async () => {
  mocks.save.mockRejectedValueOnce(new PrivateUploadContentError());
  const result = await submit({}, new File(["renamed html"], "fake.pdf", { type: "application/pdf" }));
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining("valid document"), fieldErrors: { cv: expect.stringContaining("File content") } });
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it("links a signed application to the verified identity and the selected reviewer inside the transaction", async () => {
  await expect(submit({ email: applicant.email.toUpperCase() })).rejects.toThrow(`/apply?submitted=${applicationReference}`);
  expect(mocks.prisma.hrCandidateIdentityClaim.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: {
    sessionDigest: sha256(intakeToken), revokedAt: null, consumedAt: { not: null }, sessionExpiresAt: { gt: expect.any(Date) },
    identity: { organizationId: "tenant", policyId: "policy", revokedAt: null, provedAt: { lte: expect.any(Date) } },
  } }));
  expect(tx.hrCandidateIdentityClaim.findFirst).toHaveBeenCalledTimes(2);
  expect(tx.applicant.findFirst).not.toHaveBeenCalled();
  expect(tx.applicant.create).not.toHaveBeenCalled();
  expect(tx.applicant.update).not.toHaveBeenCalled();
  expect(tx.jobApplication.create).toHaveBeenCalledWith({ data: expect.objectContaining({
    organizationId: vacancy.organizationId, vacancyId: vacancy.id, applicantId: applicant.id, candidateIdentityId: "identity", applicationOwnerId: reviewer.id,
  }) });
  expect(tx.stageSubmission.create).toHaveBeenCalledWith({ data: expect.objectContaining({ version: 1, payload: expect.objectContaining({ firstName: applicant.firstName, lastName: applicant.lastName }) }) });
  expect(tx.electronicSignature.create).toHaveBeenCalledWith({ data: expect.objectContaining({ confirmed: true, submissionId: "submission" }) });
  expect(tx.hrApplicationReviewTask.create).toHaveBeenCalledWith({ data: expect.objectContaining({
    organizationId: vacancy.organizationId, applicationId: "application", ownerUserId: reviewer.id,
  }) });
  expect(mocks.audit).toHaveBeenCalledWith(tx, expect.objectContaining({ organizationId: vacancy.organizationId, entityId: "application" }));
  expect(mocks.enqueue).toHaveBeenNthCalledWith(1, tx, expect.objectContaining({ organizationId: vacancy.organizationId, recipient: reviewer.email }));
  expect(mocks.enqueue).toHaveBeenNthCalledWith(2, tx, expect.objectContaining({ organizationId: vacancy.organizationId, recipient: applicant.email }));
});

it("rejects an existing candidate email without a current session before upload and writes", async () => {
  mocks.prisma.hrCandidateIdentityClaim.findFirst.mockResolvedValue(null);
  await expect(submit()).resolves.toMatchObject(unavailable);
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it.each([["firstName", "Different"], ["email", "different@example.invalid"]])("rejects a changed %s", async (field, value) => {
  await expect(submit({ [field]: value })).resolves.toMatchObject(unavailable);
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it("declines a proved candidate whose identity changes before commit and removes the uncommitted upload", async () => {
  tx.hrCandidateIdentityClaim.findFirst.mockResolvedValueOnce(claim).mockResolvedValueOnce(null);
  await expect(submit()).resolves.toMatchObject(unavailable);
  expect(tx.jobApplication.create).not.toHaveBeenCalled();
  expect(mocks.enqueue).not.toHaveBeenCalled();
  expect(mocks.remove).toHaveBeenCalledWith(upload.storageKey, upload.provider, upload);
});

it("fails the transaction when an outbox write fails and cleans up the uncommitted upload", async () => {
  const error = new Error("notification persistence unavailable");
  mocks.enqueue.mockRejectedValueOnce(error);
  await expect(submit()).rejects.toThrow(error);
  expect(mocks.prisma.$transaction).toHaveBeenCalledOnce();
  expect(mocks.enqueue).toHaveBeenCalledOnce();
  expect(mocks.remove).toHaveBeenCalledWith(upload.storageKey, upload.provider, upload);
});
