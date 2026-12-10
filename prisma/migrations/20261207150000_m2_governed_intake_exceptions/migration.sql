-- No historical records are linked or merged. No proof or exception policy is seeded.
ALTER TABLE "HrCandidateIntakePolicy" ADD COLUMN "reapplicationMode" TEXT, ADD COLUMN "appealMode" TEXT;

CREATE TABLE "HrCandidateIdentity" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "applicantId" TEXT NOT NULL UNIQUE,
  "policyId" TEXT NOT NULL,
  "proofReference" TEXT NOT NULL,
  "proofedByUserId" TEXT NOT NULL,
  "provedAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "HrCandidateIdentity_proofReference_unique" UNIQUE ("organizationId", "proofReference"),
  CONSTRAINT "HrCandidateIdentity_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "Applicant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "HrCandidateIdentity_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "HrCandidateIntakePolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "HrCandidateIdentityClaim" (
  "id" TEXT PRIMARY KEY,
  "identityId" TEXT NOT NULL,
  "claimDigest" TEXT NOT NULL UNIQUE,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "sessionDigest" TEXT UNIQUE,
  "sessionExpiresAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "HrCandidateIdentityClaim_identityId_fkey" FOREIGN KEY ("identityId") REFERENCES "HrCandidateIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "HrRecruitmentReapplication" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "candidateIdentityId" TEXT NOT NULL,
  "previousApplicationId" TEXT NOT NULL,
  "previousCaseVersion" INTEGER NOT NULL,
  "intendedVacancyId" TEXT NOT NULL,
  "policyId" TEXT NOT NULL,
  "authorizedByUserId" TEXT NOT NULL,
  "authorityKind" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "authorizedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "HrRecruitmentReapplication_candidateIdentityId_fkey" FOREIGN KEY ("candidateIdentityId") REFERENCES "HrCandidateIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "HrRecruitmentReapplication_previousApplicationId_fkey" FOREIGN KEY ("previousApplicationId") REFERENCES "JobApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "HrRecruitmentReapplication_intendedVacancy_fkey" FOREIGN KEY ("intendedVacancyId") REFERENCES "HrVacancy"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "HrRecruitmentReapplication_policy_fkey" FOREIGN KEY ("policyId") REFERENCES "HrCandidateIntakePolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "HrRecruitmentReapplication_scope_expiry_idx"
  ON "HrRecruitmentReapplication"("organizationId", "candidateIdentityId", "intendedVacancyId", "expiresAt");

ALTER TABLE "JobApplication" ADD COLUMN "candidateIdentityId" TEXT, ADD COLUMN "reapplicationGrantId" TEXT;
CREATE UNIQUE INDEX "JobApplication_reapplicationGrantId_key" ON "JobApplication"("reapplicationGrantId");
ALTER TABLE "JobApplication"
  ADD CONSTRAINT "JobApplication_candidateIdentityId_fkey" FOREIGN KEY ("candidateIdentityId") REFERENCES "HrCandidateIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "JobApplication_reapplicationGrantId_fkey" FOREIGN KEY ("reapplicationGrantId") REFERENCES "HrRecruitmentReapplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "JobApplication_one_active_per_verified_candidate_vacancy_key"
  ON "JobApplication"("candidateIdentityId", "vacancyId") WHERE "candidateIdentityId" IS NOT NULL
    AND "vacancyId" IS NOT NULL AND "recruitmentStatus" IS DISTINCT FROM 'REJECTED'
    AND "recruitmentStatus" IS DISTINCT FROM 'WITHDRAWN'
    AND "recruitmentStatus" IS DISTINCT FROM 'OFFER_DECLINED'
    AND "recruitmentStatus" IS DISTINCT FROM 'OFFER_EXPIRED'
    AND "recruitmentStatus" IS DISTINCT FROM 'TRANSFERRED_TO_HR';

CREATE TABLE "HrRecruitmentException" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "requestedCaseVersion" INTEGER NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "decisionPolicyId" TEXT,
  "decidedByUserId" TEXT,
  "decisionReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedAt" TIMESTAMP(3),
  CONSTRAINT "HrRecruitmentException_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "JobApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "HrRecruitmentException_applicationId_kind_requestedCaseVersion_key"
  ON "HrRecruitmentException"("applicationId", "kind", "requestedCaseVersion");
CREATE INDEX "HrRecruitmentException_organizationId_status_createdAt_idx"
  ON "HrRecruitmentException"("organizationId", "status", "createdAt");
