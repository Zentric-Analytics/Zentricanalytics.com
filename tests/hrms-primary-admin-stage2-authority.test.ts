import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ primary: vi.fn(), stage: vi.fn(), snapshot: vi.fn(), storage: vi.fn() }));
vi.mock("../src/lib/hr/permissions/primary-admin", () => ({ hasCurrentPrimaryAdminAuthority: mocks.primary }));
vi.mock("../src/lib/hr/recruitment/stage-access", () => ({ assertRecruitmentStageAccess: mocks.stage }));
vi.mock("../src/lib/hr/recruitment/stage-submission-guard", async importOriginal => ({
  ...await importOriginal<typeof import("../src/lib/hr/recruitment/stage-submission-guard")>(),
  assertStageSubmissionSnapshot: mocks.snapshot,
}));
vi.mock("../src/lib/storage", () => ({ privateUploadVersionDiagnostic: mocks.storage }));
import { stage2IdentityInspectionReadiness } from "../src/lib/hr/recruitment/stage2-identity";

function fixture() {
  const document = {
    id: "document", kind: "Stage 2 Primary ID Document", fileName: "identity.pdf", mimeType: "application/pdf",
    sizeBytes: 2048, provider: "aws-s3", restricted: true, storageBucket: "private", storageKey: "quarantine/applicants/current",
    storageVersionId: "version-4", storageEtag: "etag-4", checksum: "sha256-4", scanStatus: "CLEAN",
    scanCompletedAt: new Date("2026-12-01T00:00:00Z"), scanProvider: "aws-guardduty-s3", providerScanEventId: "scan-4",
    providerScanStatus: "NO_THREATS_FOUND", releasedAt: new Date("2026-12-01T00:01:00Z"),
  };
  const tx = {
    jobApplication: { findFirst: vi.fn().mockResolvedValue({ id: "application", organizationId: "org", applicantId: "applicant",
      status: "Candidate Information Required", recruitmentStatus: "UNDER_REVIEW", currentStageOrder: 2 }) },
    hiringStage: { findFirst: vi.fn().mockResolvedValue({ id: "stage", stageOrder: 2, status: "Under Review", submissions: [{
      id: "submission-v2", version: 2, status: "Under Review", payload: {}, documents: [{ id: "link", status: "Submitted", uploadedDocument: document }],
    }] }) },
    $queryRaw: vi.fn(),
  };
  return { tx, document };
}

describe("primary administrator Stage 2 verification authority", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.primary.mockResolvedValue(true);
    mocks.stage.mockResolvedValue({ id: "application" });
    mocks.snapshot.mockResolvedValue(undefined);
  });

  it("authorizes inspection readiness without an ordinary document.verify grant while retaining exact current-file checks", async () => {
    const { tx, document } = fixture();
    await expect(stage2IdentityInspectionReadiness(tx as never, {
      organizationId: "org", applicationId: "application", actorUserId: "primary",
      uploadedDocumentId: "document", expectedSubmissionId: "submission-v2",
      storageVersionId: document.storageVersionId, checksum: document.checksum,
    })).resolves.toEqual({ status: "READY", message: "The exact current identity file is ready for authorized inspection." });
    expect(mocks.primary).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      organizationId: "org", applicationId: "application", actorUserId: "primary",
    }), "document.verify");
    expect(mocks.stage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ stage: 2, organizationId: "org" }));
    expect(tx.jobApplication.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: {
      id: "application", organizationId: "org", deletedAt: null,
    } }));
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("still blocks an inspection when the exact current storage version does not match", async () => {
    const { tx } = fixture();
    await expect(stage2IdentityInspectionReadiness(tx as never, {
      organizationId: "org", applicationId: "application", actorUserId: "primary",
      uploadedDocumentId: "document", expectedSubmissionId: "submission-v2", storageVersionId: "old-version",
    })).resolves.toMatchObject({ status: "DOCUMENT_VERSION_CHANGED" });
  });
});
