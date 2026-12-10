-- Additive employee-operations contracts. Existing invitation, accepted offer
-- and activation history remain unchanged. No policies or grants are seeded.
ALTER TABLE "HrAccountInvitation"
    ADD COLUMN "archivedAt" TIMESTAMP(3),
    ADD COLUMN "archivedById" TEXT,
    ADD COLUMN "archiveApprovalReference" TEXT,
    ADD CONSTRAINT "HrAccountInvitation_archive_evidence_check"
        CHECK ("archivedAt" IS NULL OR
               ("archivedById" IS NOT NULL AND "archiveApprovalReference" IS NOT NULL AND "status" = 'REVOKED'));

CREATE TABLE "HrEmploymentStartPolicy" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "worksiteId" TEXT NOT NULL REFERENCES "HrLocation"("id") ON DELETE RESTRICT,
    "timezone" TEXT NOT NULL,
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "dateOnlyLocalTime" TEXT,
    "lateMode" TEXT NOT NULL CHECK ("lateMode" IN ('RUN_WHEN_READY', 'MANUAL_REVIEW')),
    "scheduledGraceMinutes" INTEGER NOT NULL CHECK ("scheduledGraceMinutes" >= 0),
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3) NOT NULL,
    "approvedById" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "approvalReference" TEXT NOT NULL CHECK (length(btrim("approvalReference")) > 0),
    CHECK ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom")
);
CREATE UNIQUE INDEX "HrEmploymentStartPolicy_organizationId_worksiteId_revision_key"
    ON "HrEmploymentStartPolicy"("organizationId", "worksiteId", "revision");
CREATE INDEX "HrEmploymentStartPolicy_organizationId_worksiteId_effective_idx"
    ON "HrEmploymentStartPolicy"("organizationId", "worksiteId", "effectiveFrom", "effectiveTo");

ALTER TABLE "HrRecruitmentOfferVersion"
    ADD COLUMN "startKind" TEXT,
    ADD COLUMN "startLocalDate" TEXT,
    ADD COLUMN "startLocalTime" TEXT,
    ADD COLUMN "startTimezone" TEXT,
    ADD COLUMN "startWorksiteId" TEXT,
    ADD COLUMN "startPolicyId" TEXT,
    ADD COLUMN "startLateMode" TEXT,
    ADD COLUMN "startGraceMinutes" INTEGER,
    ADD CONSTRAINT "HrRecruitmentOfferVersion_start_snapshot_check"
        CHECK ("startKind" IS NULL OR
               ("startKind" IN ('DATE_ONLY', 'DATE_TIME') AND "startLocalDate" IS NOT NULL
                AND "startTimezone" IS NOT NULL AND "startWorksiteId" IS NOT NULL AND "startPolicyId" IS NOT NULL
                AND "startLateMode" IS NOT NULL AND "startLateMode" IN ('RUN_WHEN_READY', 'MANUAL_REVIEW')
                AND "startGraceMinutes" IS NOT NULL AND "startGraceMinutes" >= 0
                AND ("startKind" <> 'DATE_TIME' OR "startLocalTime" IS NOT NULL)));

CREATE TABLE "HrEmployeeAccountGrant" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "actorUserId" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "targetUserId" TEXT REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "targetEmployeeId" TEXT REFERENCES "HrEmployee"("id") ON DELETE RESTRICT,
    "targetInvitationId" TEXT REFERENCES "HrAccountInvitation"("id") ON DELETE RESTRICT,
    "capability" TEXT NOT NULL CHECK ("capability" IN ('INVITATION_ISSUE', 'INVITATION_REVOKE', 'INVITATION_ARCHIVE', 'MAILBOX_VERIFY', 'MFA_RESET')),
    "approvalReference" TEXT NOT NULL CHECK (length(btrim("approvalReference")) > 0),
    "approvedById" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    CHECK ("expiresAt" > "effectiveFrom"),
    CHECK ("capability" <> 'INVITATION_ARCHIVE' OR "targetInvitationId" IS NOT NULL),
    CHECK ("capability" <> 'MFA_RESET' OR "targetUserId" IS NOT NULL)
);
CREATE INDEX "HrEmployeeAccountGrant_actor_capability_idx" ON "HrEmployeeAccountGrant"
    ("organizationId", "actorUserId", "capability", "effectiveFrom", "expiresAt");

CREATE TABLE "HrEmployeeMailboxPolicy" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "provider" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "approvedById" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "approvalReference" TEXT NOT NULL CHECK (length(btrim("approvalReference")) > 0),
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    CHECK ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom")
);
CREATE INDEX "HrEmployeeMailboxPolicy_organizationId_domain_effectiveFrom_idx"
    ON "HrEmployeeMailboxPolicy"("organizationId", "domain", "effectiveFrom", "effectiveTo");
CREATE TABLE "HrEmployeeMailboxProof" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "employeeId" TEXT NOT NULL REFERENCES "HrEmployee"("id") ON DELETE RESTRICT,
    "companyEmail" TEXT NOT NULL,
    "policyId" TEXT NOT NULL REFERENCES "HrEmployeeMailboxPolicy"("id") ON DELETE RESTRICT,
    "receiptDigest" TEXT NOT NULL CONSTRAINT "HrEmployeeMailboxProof_receiptDigest_key" UNIQUE,
    "verifiedById" TEXT NOT NULL REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "verifiedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CHECK ("expiresAt" > "verifiedAt")
);
CREATE INDEX "HrEmployeeMailboxProof_employee_policy_idx"
    ON "HrEmployeeMailboxProof"("organizationId", "employeeId", "policyId", "expiresAt");

ALTER TABLE "HrRecruitmentActivation"
    ADD COLUMN "nextAttemptAt" TIMESTAMP(3),
    ADD COLUMN "leaseId" TEXT,
    ADD COLUMN "leaseExpiresAt" TIMESTAMP(3),
    ADD COLUMN "attemptCount" INTEGER NOT NULL DEFAULT 0 CHECK ("attemptCount" >= 0),
    ADD COLUMN "automaticRetries" INTEGER NOT NULL DEFAULT 0 CHECK ("automaticRetries" >= 0),
    ADD COLUMN "disposition" TEXT,
    ADD CONSTRAINT "HrRecruitmentActivation_lease_check"
        CHECK (("leaseId" IS NULL) = ("leaseExpiresAt" IS NULL));
CREATE INDEX "HrRecruitmentActivation_nextAttemptAt_leaseExpiresAt_idx"
    ON "HrRecruitmentActivation"("nextAttemptAt", "leaseExpiresAt");
CREATE INDEX "HrEmployee_m2_activation_due_idx" ON "HrEmployee"("employmentStatus", "startDate", "id")
    WHERE "recruitmentApplicationId" IS NOT NULL AND "startDate" IS NOT NULL;

CREATE TABLE "HrRecruitmentActivationAttempt" (
    "id" TEXT PRIMARY KEY,
    "organizationId" TEXT NOT NULL REFERENCES "HrOrganization"("id") ON DELETE RESTRICT,
    "employeeId" TEXT NOT NULL REFERENCES "HrEmployee"("id") ON DELETE RESTRICT,
    "attemptNumber" INTEGER NOT NULL CHECK ("attemptNumber" > 0),
    "source" TEXT NOT NULL CHECK ("source" IN ('USER', 'SCHEDULED_JOB')),
    "actorUserId" TEXT REFERENCES "HrUser"("id") ON DELETE RESTRICT,
    "status" TEXT NOT NULL CHECK ("status" IN ('CLAIMED', 'ACTIVATED', 'BLOCKED', 'RETRY', 'REVIEW_REQUIRED')),
    "reasonCode" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "HrRecruitmentActivationAttempt_number_key" UNIQUE ("employeeId", "attemptNumber")
);
CREATE INDEX "HrRecruitmentActivationAttempt_status_idx"
    ON "HrRecruitmentActivationAttempt"("organizationId", "status", "startedAt");
