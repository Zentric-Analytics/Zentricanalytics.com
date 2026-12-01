-- Additive contact governance. Existing receipts remain unclassified; no deletion or role grant.

BEGIN;

ALTER TABLE "ContactEnquiry" ADD COLUMN "organizationId" TEXT, ADD COLUMN "lifecycleState" TEXT NOT NULL DEFAULT 'UNCLASSIFIED', ADD COLUMN "lastHandledAt" TIMESTAMP(3), ADD COLUMN "closedAt" TIMESTAMP(3), ADD COLUMN "reviewedAt" TIMESTAMP(3), ADD COLUMN "nextReviewAt" TIMESTAMP(3), ADD COLUMN "jurisdictionCode" TEXT, ADD COLUMN "legalHold" BOOLEAN, ADD COLUMN "investigation" BOOLEAN, ADD COLUMN "governanceVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ContactAuthorityGrant" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "approvalRef" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContactAuthorityGrant_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ContactRetentionPolicy" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "jurisdictionCode" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "months" INTEGER NOT NULL,
    "legalBasisRef" TEXT NOT NULL,
    "professionalVerificationRef" TEXT NOT NULL,
    "qualifiedReviewedById" TEXT NOT NULL,
    "independentApprovedById" TEXT NOT NULL,
    "approvedAt" TIMESTAMP(3) NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),

    CONSTRAINT "ContactRetentionPolicy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ContactGovernanceRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "enquiryId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sourceVersion" INTEGER NOT NULL,
    "requestedById" TEXT NOT NULL,
    "legalApprovedById" TEXT,
    "independentApprovedById" TEXT,
    "reasonRef" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ContactGovernanceRequest_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "ContactRetentionPolicy" ADD COLUMN "exceptionRef" TEXT, ADD COLUMN "anchor" TEXT NOT NULL DEFAULT 'PURPOSE_COMPLETION';

CREATE INDEX "ContactEnquiry_organizationId_lifecycleState_nextReviewAt_idx" ON "ContactEnquiry"("organizationId", "lifecycleState", "nextReviewAt");

CREATE UNIQUE INDEX "ContactAuthorityGrant_organizationId_userId_capability_key" ON "ContactAuthorityGrant"("organizationId", "userId", "capability");

CREATE UNIQUE INDEX "ContactRetentionPolicy_organizationId_jurisdictionCode_vers_key" ON "ContactRetentionPolicy"("organizationId", "jurisdictionCode", "version");

CREATE INDEX "ContactGovernanceRequest_organizationId_enquiryId_status_idx" ON "ContactGovernanceRequest"("organizationId", "enquiryId", "status");

ALTER TABLE "ContactEnquiry" ADD CONSTRAINT "ContactEnquiry_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ContactAuthorityGrant" ADD CONSTRAINT "ContactAuthorityGrant_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ContactAuthorityGrant" ADD CONSTRAINT "ContactAuthorityGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "HrUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ContactRetentionPolicy" ADD CONSTRAINT "ContactRetentionPolicy_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ContactGovernanceRequest" ADD CONSTRAINT "ContactGovernanceRequest_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ContactGovernanceRequest" ADD CONSTRAINT "ContactGovernanceRequest_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "ContactEnquiry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ContactEnquiry" ADD CONSTRAINT "ContactEnquiry_governance_state_check" CHECK ("lifecycleState" IN ('UNCLASSIFIED','ACTIVE','CLOSED','PURGED') AND "governanceVersion">=0);

ALTER TABLE "ContactAuthorityGrant" ADD CONSTRAINT "ContactAuthorityGrant_capability_check" CHECK (capability IN ('SUPPORT','LEGAL','APPROVER','PRIVACY_REVIEW','ERASURE_OPERATOR'));

ALTER TABLE "ContactRetentionPolicy" ADD CONSTRAINT "ContactRetentionPolicy_policy_check" CHECK (months BETWEEN 1 AND 120 AND "anchor" IN ('PURPOSE_COMPLETION','LATER_HANDLING') AND version>0 AND "qualifiedReviewedById"<>"independentApprovedById" AND ("jurisdictionCode"<>'NG' OR (months<=6 AND "anchor"='PURPOSE_COMPLETION') OR "exceptionRef" IS NOT NULL));

ALTER TABLE "ContactGovernanceRequest" ADD CONSTRAINT "ContactGovernanceRequest_separation_check" CHECK (kind IN ('HOLD_RELEASE','INVESTIGATION_RELEASE','EXCEPTIONAL_DELETE') AND status IN ('PENDING','LEGAL_APPROVED','APPROVED','EXECUTED','REJECTED') AND ("legalApprovedById" IS NULL OR "legalApprovedById"<>"requestedById") AND ("independentApprovedById" IS NULL OR ("independentApprovedById"<>"requestedById" AND "independentApprovedById"<>"legalApprovedById")));

COMMIT;

