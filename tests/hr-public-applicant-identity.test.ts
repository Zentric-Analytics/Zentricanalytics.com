import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    hrVacancy: { findFirst: vi.fn() }, jobApplication: { findFirst: vi.fn() },
    hrHiringTeamMember: { findFirst: vi.fn() },
    hrUser: { findFirst: vi.fn() }, $transaction: vi.fn(),
  },
  receipt: vi.fn(), save: vi.fn(), remove: vi.fn(), audit: vi.fn(), enqueue: vi.fn(),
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
vi.mock("@/lib/email", () => ({ sendAndRecordEmail: mocks.receipt }));
vi.mock("@/lib/hr/audit", () => ({ appendHrAudit: mocks.audit }));
vi.mock("@/lib/hr/notifications/outbox", () => ({ enqueueHrEmail: mocks.enqueue }));

import { submitStage1Application } from "@/app/apply/actions";
import { PrivateUploadContentError } from "@/lib/private-upload-validation";

const applicant = Object.freeze({ id: "applicant", organizationId: "tenant", firstName: "Original", lastName: "Candidate", email: "candidate@example.invalid" });
const vacancy = {
  id: "vacancy", organizationId: "tenant", status: "OPEN", vacancyNumber: "VAC-2026-000001", title: "Fictional vacancy",
  hiringTeamId: "team", publishedAt: new Date("2026-01-01T00:00:00Z"), careersVisible: true,
  opensAt: null, applicationDeadline: null, filledOpenings: 0, numberOfOpenings: 1, applicationLimit: null,
};
const reviewer = { id: "reviewer", email: "reviewer@example.invalid" };
const applicationReference = `APL-${new Date().getUTCFullYear()}-000001`;
const upload = { storageKey: "fixture", provider: "fixture" };
const unavailable = { ok: false, message: expect.stringContaining("Applications cannot be accepted for this vacancy"), fieldErrors: {} };

function transaction() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: vacancy.id }]),
    hrVacancy: { findFirstOrThrow: vi.fn().mockResolvedValue(vacancy) },
    hrHiringTeamMember: { findFirst: vi.fn().mockResolvedValue({ id: "member", user: reviewer }) },
    hrUser: { findFirst: vi.fn().mockResolvedValue({ id: "owner" }) },
    applicant: { findFirst: vi.fn().mockResolvedValue(applicant), create: vi.fn(), update: vi.fn() },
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
  tx = transaction();
  mocks.prisma.$transaction.mockImplementation(action => action(tx));
  mocks.prisma.hrVacancy.findFirst.mockResolvedValue(vacancy);
  mocks.prisma.hrUser.findFirst.mockResolvedValue(null);
  mocks.prisma.hrHiringTeamMember.findFirst.mockResolvedValue({ user: reviewer });
  mocks.prisma.jobApplication.findFirst.mockResolvedValue(null);
  mocks.save.mockResolvedValue(upload);
});

it("returns actionable file feedback before records or notices are created", async () => {
  mocks.save.mockRejectedValueOnce(new PrivateUploadContentError());
  const result = await submit({}, new File(["renamed html"], "fake.pdf", { type: "application/pdf" }));
  expect(result).toMatchObject({ ok: false, message: expect.stringContaining("valid document"), fieldErrors: { cv: expect.stringContaining("File content") } });
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it("binds the signed submission and assigned reviewer without rewriting the reusable applicant", async () => {
  await expect(submit({ email: applicant.email.toUpperCase() })).rejects.toThrow(`/apply?submitted=${applicationReference}`);
  expect(tx.applicant.findFirst).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ organizationId: vacancy.organizationId, normalizedEmail: applicant.email }),
  }));
  expect(tx.applicant.create).not.toHaveBeenCalled();
  expect(tx.applicant.update).not.toHaveBeenCalled();
  expect(tx.jobApplication.create).toHaveBeenCalledWith({ data: expect.objectContaining({
    organizationId: vacancy.organizationId, vacancyId: vacancy.id, applicantId: applicant.id, applicationOwnerId: reviewer.id,
  }) });
  expect(tx.stageSubmission.create).toHaveBeenCalledWith({ data: expect.objectContaining({ version: 1, payload: expect.objectContaining({ firstName: applicant.firstName, lastName: applicant.lastName }) }) });
  expect(tx.electronicSignature.create).toHaveBeenCalledWith({ data: expect.objectContaining({ confirmed: true, submissionId: "submission" }) });
  expect(tx.hrApplicationReviewTask.create).toHaveBeenCalledWith({ data: expect.objectContaining({
    organizationId: vacancy.organizationId, applicationId: "application", ownerUserId: reviewer.id,
  }) });
  expect(mocks.audit).toHaveBeenCalledWith(tx, expect.objectContaining({ organizationId: vacancy.organizationId, entityId: "application" }));
  expect(mocks.enqueue).toHaveBeenNthCalledWith(1, tx, expect.objectContaining({ organizationId: vacancy.organizationId, recipient: reviewer.email }));
  expect(mocks.receipt).toHaveBeenCalledWith(expect.objectContaining({ to: applicant.email }));
});

it("records the entire published title when it exceeds the free-form role limit", async () => {
  const title = "Senior engineering role ".repeat(6).trim();
  tx.hrVacancy.findFirstOrThrow.mockResolvedValue({ ...vacancy, title });
  await expect(submit({ role: "Other", otherRole: vacancy.vacancyNumber })).rejects.toThrow(/submitted=/);
  expect(tx.stageSubmission.create).toHaveBeenCalledWith({ data: expect.objectContaining({
    payload: expect.objectContaining({ otherRole: title, roleAppliedFor: title }),
  }) });
});

it("rejects a vacancy without an eligible reviewer before accepting an upload", async () => {
  mocks.prisma.hrHiringTeamMember.findFirst.mockResolvedValue(null);
  await expect(submit()).resolves.toMatchObject(unavailable);
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  expect(mocks.enqueue).not.toHaveBeenCalled();
});

it("rejects an application when the reviewer loses their grant before commit", async () => {
  tx.hrHiringTeamMember.findFirst.mockResolvedValueOnce({ id: "member", user: reviewer }).mockResolvedValueOnce(null);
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


it("preserves the upload when commit could not be reconciled", async () => {
  const error = new Error("database connection lost");
  mocks.prisma.$transaction.mockRejectedValueOnce(error);
  mocks.prisma.jobApplication.findFirst.mockResolvedValueOnce(null).mockRejectedValueOnce(error);
  await expect(submit()).rejects.toThrow(error);
  expect(mocks.remove).not.toHaveBeenCalled();
});
