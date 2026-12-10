-- New authority and evidence are opt-in. Existing hires and reviews gain no inferred approval.
CREATE TABLE "HrFinalHiringOwner" (
  "organizationId" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "establishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "HrFinalHiringDelegate" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "appointedById" TEXT NOT NULL,
  "ownerRevision" INTEGER NOT NULL,
  "appointedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "revokedById" TEXT,
  CONSTRAINT "HrFinalHiringDelegate_validity_check" CHECK ("expiresAt" > "appointedAt")
);
CREATE INDEX "HrFinalHiringDelegate_scope_idx"
  ON "HrFinalHiringDelegate"("organizationId", "applicationId", "userId", "revokedAt");

CREATE TABLE "HrFinalHiringDecision" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "handoverId" TEXT NOT NULL,
  "offerVersionId" TEXT NOT NULL,
  "offerAcceptanceId" TEXT NOT NULL,
  "evidenceDigest" TEXT NOT NULL,
  "evidence" JSONB NOT NULL,
  "kind" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "ownerRevision" INTEGER NOT NULL,
  "delegationId" TEXT,
  "checklistSubmissionId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HrFinalHiringDecision_type_check" CHECK (
    ("kind" = 'COMPANY' AND "checklistSubmissionId" IS NULL)
    OR ("kind" = 'FINAL_HR' AND "checklistSubmissionId" IS NOT NULL AND "delegationId" IS NULL)
  )
);
CREATE INDEX "HrFinalHiringDecision_scope_idx"
  ON "HrFinalHiringDecision"("organizationId", "applicationId", "kind", "createdAt");

CREATE TABLE "HrRecruitmentVerificationPolicy" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "legalEntityId" TEXT NOT NULL,
  "countryCode" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "effectiveFrom" TIMESTAMP(3) NOT NULL,
  "effectiveTo" TIMESTAMP(3),
  "approvedById" TEXT,
  "approvedAt" TIMESTAMP(3),
  "rules" JSONB NOT NULL
);
CREATE UNIQUE INDEX "HrRecruitmentVerificationPolicy_scope_revision_key"
  ON "HrRecruitmentVerificationPolicy"("organizationId", "legalEntityId", "countryCode", "revision");

CREATE TABLE "HrRecruitmentDocumentInspection" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "handoverId" TEXT NOT NULL,
  "uploadedDocumentId" TEXT NOT NULL,
  "documentVersion" INTEGER NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "storageVersionId" TEXT NOT NULL,
  "checksum" TEXT NOT NULL,
  "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "HrRecruitmentDocumentInspection_scope_key"
  ON "HrRecruitmentDocumentInspection"("handoverId", "uploadedDocumentId", "documentVersion", "actorUserId");

CREATE TABLE "HrRecruitmentEvidenceDecision" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "requirementId" TEXT NOT NULL,
  "requirementVersion" INTEGER NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "policyId" TEXT,
  "inspectionId" TEXT,
  "submissionId" TEXT,
  "stageApprovalId" TEXT,
  "reason" TEXT NOT NULL,
  "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3),
  CONSTRAINT "HrRecruitmentEvidenceDecision_reference_check" CHECK (
    ("policyId" IS NOT NULL AND "inspectionId" IS NOT NULL AND "submissionId" IS NULL)
    OR ("policyId" IS NULL AND "inspectionId" IS NULL AND "submissionId" IS NOT NULL AND "stageApprovalId" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "HrRecruitmentEvidenceDecision_version_key"
  ON "HrRecruitmentEvidenceDecision"("requirementId", "requirementVersion");

ALTER TABLE "StageApproval" ADD COLUMN "candidateFacingNote" TEXT;
ALTER TABLE "HrRecruitmentDocumentReview" ADD COLUMN "inspectionId" TEXT,
  ADD CONSTRAINT "HrRecruitmentDocumentReview_inspectionId_fkey" FOREIGN KEY ("inspectionId")
    REFERENCES "HrRecruitmentDocumentInspection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrPreHireConversion" ADD COLUMN "companyApprovalId" TEXT, ADD COLUMN "finalHrApprovalId" TEXT,
  ADD CONSTRAINT "HrPreHireConversion_companyApprovalId_fkey" FOREIGN KEY ("companyApprovalId")
    REFERENCES "HrFinalHiringDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HrPreHireConversion_finalHrApprovalId_fkey" FOREIGN KEY ("finalHrApprovalId")
    REFERENCES "HrFinalHiringDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HrPreHireConversion_paired_decisions_check" CHECK (
    ("companyApprovalId" IS NULL AND "finalHrApprovalId" IS NULL)
    OR ("companyApprovalId" IS NOT NULL AND "finalHrApprovalId" IS NOT NULL AND "companyApprovalId" <> "finalHrApprovalId")
  );
