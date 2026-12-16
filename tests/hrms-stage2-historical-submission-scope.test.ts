import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/hr/permissions/authorize", () => ({ requireAuthenticatedUser: vi.fn() }));
vi.mock("@/lib/hr/recruitment/delegation", () => ({ assertVacancyCreatorOrDelegate: vi.fn() }));
vi.mock("@/lib/storage", () => ({ privateUploadVersionDiagnostic: vi.fn() }));

import { stage2IdentityInspectionReadiness } from "@/lib/hr/recruitment/stage2-identity";

const CURRENT_STAGE2_SUBMISSION = "stage2-current-submission";

function fixture(currentStageOrder: number, options: {
  currentSubmissionId?: string; primaryAdmin?: boolean; responsibleHrUserId?: string;
} = {}) {
  const currentSubmissionId = options.currentSubmissionId ?? CURRENT_STAGE2_SUBMISSION;
  const document = {
    id: "identity-document", kind: "Stage 2 Primary ID Document", fileName: "identity.pdf",
    mimeType: "application/pdf", sizeBytes: 2048, provider: "aws-s3", restricted: true,
    storageBucket: "private-documents", storageKey: "quarantine/applicants/current/identity.pdf",
    storageVersionId: "object-version-4", storageEtag: "etag-4", checksum: "sha256-4",
    scanStatus: "CLEAN", scanCompletedAt: new Date("2026-12-01T00:00:00Z"),
    scanProvider: "aws-guardduty-s3", providerScanEventId: "scan-event-4",
    providerScanStatus: "NO_THREATS_FOUND", releasedAt: new Date("2026-12-01T00:01:00Z"),
  };
  const rawQueries: Array<{ sql: string; values: unknown[] }> = [];
  const tx = {
    $queryRaw: vi.fn(async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Array.from(parts).join("?");
      rawQueries.push({ sql, values });
      if (sql.includes("SELECT true AS authorized")) return [{ authorized: options.primaryAdmin ?? true }];
      if (sql.includes('FROM "HrUserRole" ur')) return [{ id: "document-verification-grant" }];
      if (sql.includes('SELECT id FROM "HrVacancy"')) return [{ id: "vacancy" }];
      if (sql.includes('SELECT s.id FROM "HiringStage"')) return [{ id: "stage-2" }];
      return [];
    }),
    jobApplication: {
      findFirst: vi.fn().mockResolvedValue({ id: "application", organizationId: "organization",
        applicantId: "applicant", status: "Candidate Information Required", recruitmentStatus: "UNDER_REVIEW",
        currentStageOrder }),
      findFirstOrThrow: vi.fn().mockResolvedValue({ id: "application", organizationId: "organization",
        vacancyId: "vacancy", status: "Candidate Information Required", recruitmentStatus: "UNDER_REVIEW",
        currentStageOrder }),
    },
    hrUser: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "primary-admin" }) },
    hrUserRole: { findFirst: vi.fn().mockResolvedValue({ id: "hr-admin-role" }) },
    hrVacancy: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "vacancy", hiringTeamId: "team",
      responsibleHrUserId: options.responsibleHrUserId ?? "reviewer" }) },
    hiringStage: { findFirst: vi.fn().mockResolvedValue({ id: "stage-2", stageOrder: 2, status: "Under Review",
      submissions: [{ id: currentSubmissionId, version: 4, status: "Under Review", payload: {}, documents: [
        { id: "document-link", status: "Submitted", uploadedDocument: document },
      ] }],
    }) },
    stageSubmission: { findFirst: vi.fn().mockResolvedValue({ id: currentSubmissionId }) },
  };
  return { tx, rawQueries, document };
}

const input = (expectedSubmissionId = CURRENT_STAGE2_SUBMISSION, actorUserId = "primary-admin") => ({
  organizationId: "organization", applicationId: "application", actorUserId,
  uploadedDocumentId: "identity-document", expectedSubmissionId,
});

describe("Stage 2 historical identity submission scope", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([2, 3, 4, 5, 6, 7, 8])(
    "validates the exact Stage 2 submission when the application is at Stage %i",
    async currentStageOrder => {
      const { tx, rawQueries, document } = fixture(currentStageOrder);
      await expect(stage2IdentityInspectionReadiness(tx as never, {
        ...input(), storageVersionId: document.storageVersionId, checksum: document.checksum,
      })).resolves.toMatchObject({ status: "READY" });

      const stageSnapshots = rawQueries.filter(({ sql }) => sql.includes('SELECT s.id FROM "HiringStage"'));
      expect(stageSnapshots).toHaveLength(1);
      expect(stageSnapshots[0].values[2]).toBe(2);
      expect(tx.stageSubmission.findFirst).toHaveBeenCalledWith(expect.objectContaining({
        where: { stageId: "stage-2" },
      }));
      expect(tx.jobApplication.findFirstOrThrow).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: "application", organizationId: "organization", deletedAt: null },
      }));
    },
  );

  it("rejects a stale Stage 2 ID as a changed submission, not an authorization failure", async () => {
    const { tx, rawQueries } = fixture(6);
    const readiness = await stage2IdentityInspectionReadiness(tx as never, input("stage2-old-submission"));

    expect(readiness).toMatchObject({ status: "SUBMISSION_CHANGED" });
    expect(readiness.message).toContain("Reload");
    expect(readiness.status).not.toBe("REVIEW_AUTHORIZATION_REQUIRED");
    expect(rawQueries.filter(({ sql }) => sql.includes('SELECT s.id FROM "HiringStage"'))[0].values[2]).toBe(2);
  });

  it("does not let the Stage 2 identifier enter the Stage 6 authorization call", async () => {
    const { tx, rawQueries } = fixture(6);
    await stage2IdentityInspectionReadiness(tx as never, input());

    const stage6SnapshotChecks = rawQueries.filter(({ sql, values }) =>
      sql.includes('SELECT s.id FROM "HiringStage"') && values[2] === 6,
    );
    expect(stage6SnapshotChecks).toHaveLength(0);
    expect(tx.stageSubmission.findFirst).toHaveBeenCalledTimes(1);
  });

  it("keeps ordinary historical reviewers subject to the assigned Stage 6 HR role", async () => {
    const assigned = fixture(6, { primaryAdmin: false, responsibleHrUserId: "reviewer" });
    await expect(stage2IdentityInspectionReadiness(assigned.tx as never, input(CURRENT_STAGE2_SUBMISSION, "reviewer")))
      .resolves.toMatchObject({ status: "READY" });
    expect(assigned.tx.hrUserRole.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ userId: "reviewer", revokedAt: null }),
    }));

    const unassigned = fixture(6, { primaryAdmin: false, responsibleHrUserId: "someone-else" });
    await expect(stage2IdentityInspectionReadiness(unassigned.tx as never, input(CURRENT_STAGE2_SUBMISSION, "reviewer")))
      .resolves.toMatchObject({ status: "REVIEW_AUTHORIZATION_REQUIRED" });
  });
});
