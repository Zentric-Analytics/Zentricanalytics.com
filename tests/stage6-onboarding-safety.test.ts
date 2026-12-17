import { describe, expect, it, vi } from "vitest";
import { cleanupStage6UploadsSafely, stage6EligibilityEvidenceMayBeSubmitted } from "@/lib/hr/recruitment/stage6-submission-safety";

describe("Stage 6 eligibility and private upload recovery", () => {
  it("allows evidence only for pending, rejected, or expired verified requirements", () => {
    const now = new Date("2026-12-17T12:00:00Z");
    expect(stage6EligibilityEvidenceMayBeSubmitted({ status: "PENDING_SUBMISSION" }, now)).toBe(true);
    expect(stage6EligibilityEvidenceMayBeSubmitted({ status: "REJECTED" }, now)).toBe(true);
    expect(stage6EligibilityEvidenceMayBeSubmitted({ status: "VERIFIED", expiresAt: new Date("2026-12-16T12:00:00Z") }, now)).toBe(true);
    expect(stage6EligibilityEvidenceMayBeSubmitted({ status: "VERIFIED", expiresAt: new Date("2026-12-18T12:00:00Z") }, now)).toBe(false);
    expect(stage6EligibilityEvidenceMayBeSubmitted({ status: "SUBMITTED" }, now)).toBe(false);
  });

  it("does not let cleanup failures mask the original error or delete referenced or uncertain objects", async () => {
    const original = new Error("database transaction failed");
    const uploads = ["referenced", "unknown", "delete-fails", "delete-ok"].map(storageKey => ({ storageKey, provider: "aws-s3", storageBucket: "private", storageVersionId: `v-${storageKey}` }));
    const deletes = vi.fn(async (upload: { storageKey: string }) => { if (upload.storageKey === "delete-fails") throw new Error("storage cleanup failed"); });
    const recordOutcome = vi.fn(async () => { throw new Error("audit unavailable"); });
    const onAuditFailure = vi.fn();
    const result = await cleanupStage6UploadsSafely({ uploads, originalError: original,
      hasCommittedReference: async upload => { if (upload.storageKey === "unknown") throw new Error("query unavailable"); return upload.storageKey === "referenced"; },
      deleteUpload: deletes, recordOutcome, onAuditFailure });
    expect(result.originalErrorName).toBe("Error");
    expect(result.preservedReferenced).toBe(1);
    expect(result.referenceCheckFailed).toBe(1);
    expect(result.deletionFailed).toBe(1);
    expect(result.deleted).toBe(1);
    expect(deletes.mock.calls.map(call => call[0].storageKey)).toEqual(["delete-fails", "delete-ok"]);
    expect(onAuditFailure).toHaveBeenCalledOnce();
  });
});
