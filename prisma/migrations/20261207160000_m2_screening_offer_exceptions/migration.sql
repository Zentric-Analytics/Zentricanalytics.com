-- Acceptance rows remain unchanged and unique for each immutable offer version.
-- A single offer aggregate can now have more than one accepted version over time.
CREATE INDEX "HrRecruitmentOfferAcceptance_history_idx"
    ON "HrRecruitmentOfferAcceptance"("offerId", "acceptedAt");
DROP INDEX "HrRecruitmentOfferAcceptance_offerId_key";

CREATE TABLE "HrRecruitmentOfferAmendmentPolicy" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "category" TEXT NOT NULL CHECK ("category" IN ('START', 'COMPENSATION', 'WORK_MODE', 'OTHER_TERMS')),
    "permittedAuthorId" TEXT REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "permittedReviewerId" TEXT REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "ownerUserId" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "ownerRevision" INTEGER NOT NULL CHECK ("ownerRevision" > 0),
    "approvalReference" TEXT NOT NULL CHECK (length(btrim("approvalReference")) > 0),
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    CHECK ("expiresAt" > "effectiveFrom")
);
CREATE INDEX "HrRecruitmentOfferAmendmentPolicy_scope_idx"
    ON "HrRecruitmentOfferAmendmentPolicy"("organizationId", "category", "effectiveFrom", "expiresAt");

CREATE TABLE "HrRecruitmentOfferAmendment" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "applicationId" TEXT NOT NULL REFERENCES "JobApplication"("id") ON DELETE RESTRICT,
    "offerId" TEXT NOT NULL REFERENCES "HrRecruitmentOffer"("id") ON DELETE RESTRICT,
    "baseOfferVersionId" TEXT NOT NULL REFERENCES "HrRecruitmentOfferVersion"("id") ON DELETE RESTRICT,
    "proposedOfferVersionId" TEXT NOT NULL UNIQUE REFERENCES "HrRecruitmentOfferVersion"("id") ON DELETE RESTRICT,
    "policyId" TEXT NOT NULL REFERENCES "HrRecruitmentOfferAmendmentPolicy"("id") ON DELETE RESTRICT,
    "category" TEXT NOT NULL CHECK ("category" IN ('START', 'COMPENSATION', 'WORK_MODE', 'OTHER_TERMS')),
    "status" TEXT NOT NULL DEFAULT 'DRAFT' CHECK ("status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ISSUED', 'ACCEPTED', 'REJECTED', 'DECLINED', 'EXPIRED')),
    "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version" > 0),
    "internalReason" TEXT NOT NULL,
    "candidateSummary" TEXT NOT NULL,
    "draftedById" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "approvedById" TEXT REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "approvedAt" TIMESTAMP(3),
    "issuedAt" TIMESTAMP(3),
    "decisionAt" TIMESTAMP(3),
    "candidateDecisionNote" TEXT,
    "acceptedResponseId" TEXT UNIQUE REFERENCES "HrRecruitmentOfferAcceptance"("id") ON DELETE RESTRICT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ("baseOfferVersionId" <> "proposedOfferVersionId"),
    CHECK ("approvedById" IS NULL OR "approvedById" <> "draftedById"),
    CHECK (("status" = 'ACCEPTED') = ("acceptedResponseId" IS NOT NULL))
);
CREATE INDEX "HrRecruitmentOfferAmendment_scope_idx"
    ON "HrRecruitmentOfferAmendment"("organizationId", "applicationId", "status", "createdAt");
CREATE UNIQUE INDEX "HrRecruitmentOfferAmendment_one_pending_idx" ON "HrRecruitmentOfferAmendment"("offerId")
    WHERE "status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ISSUED');

CREATE TABLE "HrRecruitmentScreeningWaiverPolicy" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "activityKind" TEXT NOT NULL CHECK ("activityKind" IN ('INTERVIEW', 'ASSESSMENT')),
    "conditionCode" TEXT NOT NULL CHECK (length(btrim("conditionCode")) > 0),
    "authorizedActorId" TEXT REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "ownerUserId" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "ownerRevision" INTEGER NOT NULL CHECK ("ownerRevision" > 0),
    "approvalReference" TEXT NOT NULL CHECK (length(btrim("approvalReference")) > 0),
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    CHECK ("expiresAt" > "effectiveFrom")
);
CREATE INDEX "HrRecruitmentScreeningWaiverPolicy_scope_idx"
    ON "HrRecruitmentScreeningWaiverPolicy"("organizationId", "activityKind", "effectiveFrom", "expiresAt");

CREATE TABLE "HrRecruitmentScreeningWaiverDecision" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "applicationId" TEXT NOT NULL REFERENCES "JobApplication"("id") ON DELETE RESTRICT,
    "activityKind" TEXT NOT NULL CHECK ("activityKind" IN ('INTERVIEW', 'ASSESSMENT')),
    "activityId" TEXT NOT NULL,
    "activityVersion" INTEGER NOT NULL CHECK ("activityVersion" > 0),
    "policyId" TEXT NOT NULL REFERENCES "HrRecruitmentScreeningWaiverPolicy"("id") ON DELETE RESTRICT,
    "conditionCode" TEXT NOT NULL,
    "outcome" TEXT NOT NULL CHECK ("outcome" IN ('APPROVED', 'REJECTED')),
    "actorUserId" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "reason" TEXT NOT NULL,
    "evidenceNoteId" TEXT NOT NULL REFERENCES "AdminNote"("id") ON DELETE RESTRICT,
    "evidenceDigest" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CHECK ("expiresAt" > "decidedAt")
);
CREATE INDEX "HrRecruitmentScreeningWaiverDecision_case_idx"
    ON "HrRecruitmentScreeningWaiverDecision"("organizationId", "applicationId", "activityKind", "activityId", "decidedAt");
