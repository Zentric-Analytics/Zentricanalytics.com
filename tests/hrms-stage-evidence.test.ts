import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({ access: vi.fn(), verification: vi.fn() }));
vi.mock("@/lib/hr/recruitment/stage-access", () => ({ assertRecruitmentStageAccess: mocks.access }));
vi.mock("@/lib/hr/recruitment/verification-evidence", () => ({ requireCurrentHandoverVerification: mocks.verification }));
import { requireCurrentDocumentInspection } from "../src/lib/hr/recruitment/document-inspection";
import { requireFinalizedRecruitmentConversionAuthority } from "../src/lib/hr/recruitment/final-hiring";
import { reconcileApprovedStageEvidence } from "../src/lib/hr/recruitment/stage-evidence";

const scope = { organizationId: "org", applicationId: "app", actorUserId: "hr" };
function fixture() {
  const tx = {
    hrRecruitmentHandover: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "handover" }) },
    hrRecruitmentRequirement: { updateMany: vi.fn() },
  };
  return { tx, run: () => reconcileApprovedStageEvidence(tx as unknown as Prisma.TransactionClient, scope) };
}

describe("approved stage evidence bridge", () => {
  beforeEach(() => vi.clearAllMocks());
  it("requires authorization before reading evidence", async () => {
    const f = fixture();
    mocks.access.mockRejectedValueOnce(new Error("Denied"));
    await expect(f.run()).rejects.toThrow("Denied");
    expect(f.tx.hrRecruitmentHandover.findFirstOrThrow).not.toHaveBeenCalled();
  });
  it("validates the current scoped handover without writing eligibility decisions", async () => {
    const f = fixture();
    await expect(f.run()).resolves.toEqual({ updated: [], handoverId: "handover" });
    expect(f.tx.hrRecruitmentHandover.findFirstOrThrow).toHaveBeenCalledWith({
      where: { organizationId: "org", applicationId: "app" },
    });
    expect(mocks.verification).toHaveBeenCalledWith(f.tx, { organizationId: "org", handoverId: "handover" });
    expect(f.tx.hrRecruitmentRequirement.updateMany).not.toHaveBeenCalled();
  });
  it("does not convert a stage attestation into an identity or work eligibility decision", async () => {
    const f = fixture();
    mocks.verification.mockRejectedValueOnce(new Error("A mandatory verification has no current attributable evidence."));
    await expect(f.run()).rejects.toThrow("no current attributable evidence");
    expect(f.tx.hrRecruitmentRequirement.updateMany).not.toHaveBeenCalled();
  });
});

describe("exact inspection evidence in final hiring", () => {
  it("uses inspection columns when given a larger application scope", async () => {
    const input = { ...scope, handoverId: "handover", uploadedDocumentId: "document", documentVersion: 1, inspectionId: "inspection" };
    const document = { provider: "aws-s3", restricted: true, storageBucket: "private", storageKey: "quarantine/applicants/test.pdf",
      storageVersionId: "storage-version", storageEtag: "etag", checksum: "checksum", scanStatus: "CLEAN", scanProvider: "aws-guardduty-s3",
      providerScanStatus: "NO_THREATS_FOUND", providerScanEventId: "event", releasedAt: new Date(), scanCompletedAt: new Date(), applicantDocuments: [] };
    const inspection = { id: "inspection" };
    const tx = {
      hrRecruitmentHandover: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "handover", applicationId: "app" }) },
      uploadedDocument: { findFirstOrThrow: vi.fn().mockResolvedValue(document) },
      hrRecruitmentDocumentReview: { findMany: vi.fn().mockResolvedValue([]) },
      hrRecruitmentDocumentInspection: { findFirst: vi.fn().mockResolvedValue(inspection) },
    };
    await expect(requireCurrentDocumentInspection(tx as unknown as Prisma.TransactionClient, input)).resolves.toEqual({ inspection, document });
    expect(tx.hrRecruitmentDocumentInspection.findFirst).toHaveBeenCalledExactlyOnceWith({ where: {
      organizationId: "org", handoverId: "handover", uploadedDocumentId: "document", documentVersion: 1,
      id: "inspection", actorUserId: "hr", confirmedAt: { not: null }, storageVersionId: "storage-version", checksum: "checksum",
    } });
  });
});

describe("recorded conversion evidence for account setup", () => {
  it("looks up the employee and application without using the calling HR actor as a conversion column", async () => {
    const tx = { hrPreHireConversion: { findFirst: vi.fn().mockResolvedValue(null) } };
    const input = { ...scope, employeeId: "employee" };
    await expect(requireFinalizedRecruitmentConversionAuthority(tx as unknown as Prisma.TransactionClient, input))
      .rejects.toThrow("Conversion lacks attributable independent final hiring decisions.");
    expect(tx.hrPreHireConversion.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { organizationId: "org", applicationId: "app", employeeId: "employee" },
      include: { companyApproval: true, finalHrApproval: true },
    });
  });
});
