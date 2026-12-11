import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptOffer, approveOffer, createApprovedAgreementHandover, rejectOfferApproval } from "../src/lib/hr/recruitment/offers";
import { assertVacancyCreatorOrDelegate } from "../src/lib/hr/recruitment/delegation";
import { enqueueHrEmail } from "../src/lib/hr/notifications/outbox";
vi.mock("../src/lib/hr/recruitment/delegation", () => ({ assertVacancyCreatorOrDelegate: vi.fn() }));
vi.mock("../src/lib/hr/recruitment/handover", () => ({ initializeHandoverRequirements: vi.fn() }));
vi.mock("../src/lib/hr/notifications/outbox", () => ({ enqueueHrEmail: vi.fn() }));
function fixture(status = "ISSUED") {
  const startDate = new Date("2098-12-07T17:00:00Z");
  const activeVersion = { id: "v1", version: 1, createdById: "drafter", expiresAt: new Date("2099-01-01"), positionTitle: "Engineer",
    salary: 100, currency: "NGN", workMode: "REMOTE", startKind: "DATE_TIME", startLocalDate: "2098-12-07",
    startLocalTime: "17:00", startTimezone: "UTC", startDate, startWorksiteId: "worksite", startPolicyId: "start-policy",
    startLateMode: "RUN_WHEN_READY", startGraceMinutes: 30 };
  const offer = { id: "offer", applicationId: "application", activeVersionId: "v1", acceptedVersionId: "v1", version: 1, createdById: "creator", status, activeVersion };
  const application = { id: "application", currentStageOrder: 4, status: "Offer Pending", applicantId: "candidate", vacancyId: "vacancy", applicationId: "public", applicant: { email: "candidate@example.test", fullName: "Test" } };
  const acceptance = { id: "accepted", offerId: offer.id, applicantId: "candidate", offerVersionId: "v1" };
  const mocks = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "offer" }]),
    hrRecruitmentOffer: { findFirstOrThrow: vi.fn().mockResolvedValue(offer), updateMany: vi.fn().mockResolvedValue({ count: 1 }), update: vi.fn() },
    hrRecruitmentOfferVersion: { findFirstOrThrow: vi.fn().mockResolvedValue(activeVersion) },
    hrUserRole: { findFirst: vi.fn().mockResolvedValue({ id: "active-offer-authority" }) },
    jobApplication: { findFirstOrThrow: vi.fn().mockResolvedValue(application), update: vi.fn(), updateMany: vi.fn() },
    hrRecruitmentOfferApproval: { upsert: vi.fn(), create: vi.fn() },
    hrHiringTeamMember: { findMany: vi.fn().mockResolvedValue([{ userId: "member", user: { email: "member@company.test" } }]) },
    hrRecruitmentOfferAcceptance: { upsert: vi.fn().mockResolvedValue(acceptance), findUniqueOrThrow: vi.fn().mockResolvedValue(acceptance) },
    hiringStage: { findFirst: vi.fn().mockResolvedValue({ status: "Approved" }),
      findMany: vi.fn().mockResolvedValue([1, 2, 3].map(stageOrder => ({ stageOrder, status: "Approved" }))), updateMany: vi.fn() },
    offer: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    employmentAgreement: { findUnique: vi.fn().mockResolvedValue({ status: "Approved", candidateSubmittedAt: new Date() }) },
    hrVacancy: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "vacancy", hiringTeamId: "team" }), findFirst: vi.fn().mockResolvedValue({ responsibleHrUserId: "hr", responsibleHrTeamId: "team" }) },
    hrUser: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "hr", email: "hr@example.test" }) },
    hrRecruitmentHandover: { upsert: vi.fn().mockResolvedValue({ id: "handover" }) },
    hrAuditEvent: { create: vi.fn() },
  };
  return { tx: mocks as unknown as Prisma.TransactionClient, mocks };
}
describe("reviewed offer approval and agreement handover", () => {
  beforeEach(() => vi.clearAllMocks());
  it("allows the scoped vacancy creator to approve a version authored by another actor", async () => {
    const { tx, mocks } = fixture("PENDING_APPROVAL");
    await approveOffer(tx, { organizationId: "org", offerId: "offer", actorUserId: "creator" });
    expect(assertVacancyCreatorOrDelegate).toHaveBeenCalledWith(tx, expect.objectContaining({ vacancyId: "vacancy", actorUserId: "creator" }));
    expect(mocks.hrRecruitmentOfferApproval.upsert.mock.calls[0][0].create.offerVersionId).toBe("v1");
  });
  it("blocks the exact version's own author even when the vacancy delegates authority", async () => {
    const { tx, mocks } = fixture("PENDING_APPROVAL");
    await expect(approveOffer(tx, { organizationId: "org", offerId: "offer", actorUserId: "drafter" })).rejects.toThrow("different authorized reviewer");
    expect(mocks.hrRecruitmentOfferApproval.upsert).not.toHaveBeenCalled();
  });
  it("allows a live primary administrator to approve the exact version and audits the explicit decision", async () => {
    const { tx, mocks } = fixture("PENDING_APPROVAL");
    mocks.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) =>
      sql.join("").includes('"isPrimaryAdmin"') ? [{ id: "drafter", authorized: true } as { id: string }] : [{ id: "locked" }]);
    await expect(approveOffer(tx, { organizationId: "org", offerId: "offer", actorUserId: "drafter" })).rejects.toThrow("Enter a reason");
    await approveOffer(tx, { organizationId: "org", offerId: "offer", actorUserId: "drafter", comments: "Explicit approval" });
    expect(assertVacancyCreatorOrDelegate).not.toHaveBeenCalled();
    expect(mocks.hrAuditEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      actorUserId: "drafter", reason: "Explicit approval",
      newValues: expect.objectContaining({ status: "APPROVED", offerVersionId: "v1", offerVersion: 1, primaryAdministratorSelfDecision: true, decidedAt: expect.any(String) }),
    }) });
    expect(enqueueHrEmail).not.toHaveBeenCalled();
  });
  it("denies an ordinary administrator's own rejection as well as approval", async () => {
    const { tx, mocks } = fixture("PENDING_APPROVAL");
    await expect(rejectOfferApproval(tx, { organizationId: "org", offerId: "offer", actorUserId: "drafter", expectedVersion: 1, reason: "Self decision" })).rejects.toThrow("different authorized reviewer");
    expect(mocks.hrRecruitmentOfferApproval.create).not.toHaveBeenCalled();
  });
  it("denies actors rejected by scoped authority", async () => {
    const { tx, mocks } = fixture("PENDING_APPROVAL");
    vi.mocked(assertVacancyCreatorOrDelegate).mockRejectedValueOnce(new Error("Not selected"));
    await expect(approveOffer(tx, { organizationId: "org", offerId: "offer", actorUserId: "other" })).rejects.toThrow("Not selected");
    expect(mocks.hrRecruitmentOfferApproval.upsert).not.toHaveBeenCalled();
  });
  it("declines internally and notifies only hiring team", async () => {
    const { tx, mocks } = fixture();
    const offer = await mocks.hrRecruitmentOffer.findFirstOrThrow(); offer.status = "PENDING_APPROVAL";
    vi.mocked(assertVacancyCreatorOrDelegate).mockResolvedValueOnce({ hiringTeamId: "team" } as never);
    await rejectOfferApproval(tx, { organizationId: "org", offerId: "offer", actorUserId: "creator", expectedVersion: 1, reason: "Not selected" });
    expect(mocks.hrRecruitmentOfferApproval.create).toHaveBeenCalledWith({ data: expect.objectContaining({ decision: "REJECTED", offerVersionId: "v1" }) });
    expect(enqueueHrEmail).toHaveBeenCalledTimes(1);
    expect(enqueueHrEmail).toHaveBeenCalledWith(tx, expect.objectContaining({ recipient: "member@company.test" }));
    expect(mocks.jobApplication.update).not.toHaveBeenCalled();
  });
  it("cannot internally decline an issued offer", async () => {
    const { tx, mocks } = fixture();
    const offer = await mocks.hrRecruitmentOffer.findFirstOrThrow(); offer.status = "ISSUED";
    await expect(rejectOfferApproval(tx, { organizationId: "org", offerId: "offer", actorUserId: "creator", expectedVersion: 1, reason: "Not selected" })).rejects.toThrow("awaiting approval");
    expect(enqueueHrEmail).not.toHaveBeenCalled();
  });
  it("rejects concurrently changed exact offer versions", async () => {
    const { tx, mocks } = fixture("PENDING_APPROVAL");
    mocks.hrRecruitmentOffer.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(approveOffer(tx, { organizationId: "org", offerId: "offer", actorUserId: "creator" })).rejects.toThrow("concurrently");
    expect(mocks.hrRecruitmentOfferApproval.upsert).not.toHaveBeenCalled();
  });
  it("acceptance only acknowledges candidate and does not create HR handover", async () => {
    const { tx, mocks } = fixture();
    await acceptOffer(tx, { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" });
    expect(mocks.hrRecruitmentHandover.upsert).not.toHaveBeenCalled();
    expect(enqueueHrEmail).toHaveBeenCalledTimes(1);
    expect(enqueueHrEmail).toHaveBeenCalledWith(tx, expect.objectContaining({ recipient: "candidate@example.test" }));
  });
  it("does not append a second acceptance audit when an accepted offer is retried", async () => {
    const { tx, mocks } = fixture();
    const offer = await mocks.hrRecruitmentOffer.findFirstOrThrow();
    offer.status = "ISSUED";
    mocks.hrRecruitmentOffer.updateMany.mockImplementation(async () => { offer.status = "ACCEPTED"; return { count: 1 }; });
    const input = { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" };
    await acceptOffer(tx, input);
    await acceptOffer(tx, input);
    expect(mocks.hrAuditEvent.create).toHaveBeenCalledTimes(1);
    expect(mocks.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(mocks.hrRecruitmentOfferAcceptance.upsert.mock.invocationCallOrder[0]);
  });
  it("requires the organization-scoped offer lock before acceptance writes", async () => {
    const { tx, mocks } = fixture();
    mocks.$queryRaw.mockResolvedValueOnce([{ id: "application" }]).mockResolvedValueOnce([]);
    await expect(acceptOffer(tx, { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" })).rejects.toThrow("Offer not found");
    expect(mocks.hrRecruitmentOfferAcceptance.upsert).not.toHaveBeenCalled();
    expect(mocks.$queryRaw.mock.calls[1].slice(1)).toEqual(["offer", "org"]);
    expect(mocks.$queryRaw.mock.calls[1][0].join("?")).toContain("FOR UPDATE");
  });
  it("does not repeat history when another request already claimed acceptance", async () => {
    const { tx, mocks } = fixture();
    const offer = await mocks.hrRecruitmentOffer.findFirstOrThrow();
    offer.status = "ISSUED";
    mocks.hrRecruitmentOffer.updateMany.mockResolvedValueOnce({ count: 0 });
    await acceptOffer(tx, { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" });
    expect(mocks.hrRecruitmentOffer.findFirstOrThrow).toHaveBeenLastCalledWith({ where: {
      id: "offer", organizationId: "org", status: "ACCEPTED", activeVersionId: "v1", acceptedVersionId: "v1",
    } });
    expect(mocks.jobApplication.update).not.toHaveBeenCalled();
    expect(mocks.hrAuditEvent.create).not.toHaveBeenCalled();
  });
  it("rejects a conflicting change rather than treating it as a successful acceptance retry", async () => {
    const { tx, mocks } = fixture();
    const offer = await mocks.hrRecruitmentOffer.findFirstOrThrow();
    offer.status = "ISSUED";
    mocks.hrRecruitmentOffer.findFirstOrThrow.mockResolvedValueOnce(offer).mockResolvedValueOnce(offer).mockRejectedValueOnce(new Error("No matching accepted version"));
    mocks.hrRecruitmentOffer.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(acceptOffer(tx, { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" })).rejects.toThrow("No matching accepted version");
    expect(mocks.hrAuditEvent.create).not.toHaveBeenCalled();
    expect(enqueueHrEmail).not.toHaveBeenCalled();
  });
  it("rejects acceptance for an already accepted different version", async () => {
    const { tx, mocks } = fixture();
    mocks.hrRecruitmentOfferAcceptance.upsert.mockResolvedValueOnce({ id: "accepted", applicantId: "candidate", offerVersionId: "other" });
    await expect(acceptOffer(tx, { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" })).rejects.toThrow("different candidate or version");
    expect(enqueueHrEmail).not.toHaveBeenCalled();
  });
  it("rejects handover when accepted version is inconsistent", async () => {
    const { tx, mocks } = fixture();
    mocks.hrRecruitmentOfferAcceptance.findUniqueOrThrow.mockResolvedValueOnce({ id: "accepted", applicantId: "candidate", offerVersionId: "other" });
    await expect(createApprovedAgreementHandover(tx, { organizationId: "org", applicationId: "application", actorUserId: "creator" })).rejects.toThrow("version does not match");
    expect(mocks.hrRecruitmentHandover.upsert).not.toHaveBeenCalled();
  });
  it.each(["ISSUED", "ACCEPTED"])("synchronizes the summary on %s acceptance without regressing later stages", async (status) => {
    const { tx, mocks } = fixture();
    const offer = await mocks.hrRecruitmentOffer.findFirstOrThrow();
    offer.status = status;
    Object.assign(offer.activeVersion, { id: "v1" });
    mocks.hiringStage.findMany.mockResolvedValueOnce([1, 2, 3, 4].map((stageOrder) => ({ stageOrder, status: "Approved" })));
    const legacy = { findUnique: vi.fn().mockResolvedValue({ specialConditions: "Governed offer version: v1", status: "Accepted" }), create: vi.fn() };
    Object.assign(tx, { offer: legacy });
    await acceptOffer(tx, { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" });
    expect(mocks.jobApplication.updateMany).toHaveBeenCalledWith({
      where: { id: "application", organizationId: "org", currentStageOrder: { lte: 5 }, status: { in: ["Offer Pending", "Offer Sent", "Agreement Pending"] } },
      data: { status: "Agreement Pending", currentStageOrder: 5 },
    });
    expect(legacy.create).not.toHaveBeenCalled();
    expect(mocks.hrRecruitmentHandover.upsert).not.toHaveBeenCalled();
    if (status === "ACCEPTED") expect(mocks.jobApplication.update).not.toHaveBeenCalled();
  });
  it("requires completed signed agreement before handover", async () => {
    const { tx, mocks } = fixture();
    mocks.employmentAgreement.findUnique.mockResolvedValueOnce({ status: "Draft", candidateSubmittedAt: new Date() });
    await expect(createApprovedAgreementHandover(tx, { organizationId: "org", applicationId: "application", actorUserId: "creator" })).rejects.toThrow("signed and approved");
    expect(mocks.hrRecruitmentHandover.upsert).not.toHaveBeenCalled();
  });
  it("blocks governed acceptance if earlier applicant stages are incomplete", async () => {
    const { tx, mocks } = fixture();
    mocks.hiringStage.findMany.mockResolvedValueOnce([{ stageOrder: 1, status: "Under Review" }]);
    await expect(acceptOffer(tx, { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" })).rejects.toThrow("initial application");
  });
  it("bridges accepted exact offer into agreement stage without sending handover", async () => {
    const { tx, mocks } = fixture();
    mocks.hiringStage.findMany.mockResolvedValueOnce([1, 2, 3].map((stageOrder) => ({ stageOrder, status: "Approved" })));
    const offer = await mocks.hrRecruitmentOffer.findFirstOrThrow();
    Object.assign(offer.activeVersion, { id: "v1", positionTitle: "Engineer", salary: 100, currency: "NGN", startDate: new Date(), workMode: "REMOTE" });
    const legacy = { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() };
    Object.assign(tx, { offer: legacy });
    Object.assign(mocks.jobApplication, { updateMany: vi.fn() });
    await acceptOffer(tx, { organizationId: "org", offerId: "offer", applicantId: "candidate", offerVersionId: "v1", method: "PORTAL" });
    expect(legacy.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "Accepted", specialConditions: "Governed offer version: v1" }) }));
    expect(mocks.hiringStage.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ stageOrder: 5 }), data: expect.objectContaining({ status: "Available" }) }));
    expect(mocks.hrRecruitmentHandover.upsert).not.toHaveBeenCalled();
  });
  it("assigns and notifies only the named HR after agreement approval", async () => {
    const { tx, mocks } = fixture();
    await createApprovedAgreementHandover(tx, { organizationId: "org", applicationId: "application", actorUserId: "creator" });
    expect(mocks.hrRecruitmentHandover.upsert.mock.calls[0][0].create.ownerUserId).toBe("hr");
    expect(enqueueHrEmail).toHaveBeenCalledWith(tx, expect.objectContaining({ recipient: "hr@example.test" }));
  });
});
