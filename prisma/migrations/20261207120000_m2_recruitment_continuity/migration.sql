-- Preserve prior agreement contents and signatures as recorded. Only newly
-- released agreements receive an attributable immutable revision.
CREATE TABLE "EmploymentAgreementRevision" (
  "id" TEXT NOT NULL,
  "agreementId" TEXT NOT NULL,
  "acceptedOfferVersionId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "agreementText" TEXT NOT NULL,
  "roleSchedule" JSONB NOT NULL,
  "contentDigest" TEXT NOT NULL,
  "releasedByUserId" TEXT NOT NULL,
  "releasedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmploymentAgreementRevision_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EmploymentAgreementRevision_agreementId_fkey" FOREIGN KEY ("agreementId")
    REFERENCES "EmploymentAgreement"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "EmploymentAgreementRevision_agreementId_version_key"
  ON "EmploymentAgreementRevision"("agreementId", "version");

ALTER TABLE "EmploymentAgreement" ADD COLUMN "activeRevisionId" TEXT;
CREATE UNIQUE INDEX "EmploymentAgreement_activeRevisionId_key" ON "EmploymentAgreement"("activeRevisionId");
ALTER TABLE "EmploymentAgreement" ADD CONSTRAINT "EmploymentAgreement_activeRevisionId_fkey"
  FOREIGN KEY ("activeRevisionId") REFERENCES "EmploymentAgreementRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StageSubmission" ADD COLUMN "agreementRevisionId" TEXT;
ALTER TABLE "StageSubmission" ADD CONSTRAINT "StageSubmission_agreementRevisionId_fkey"
  FOREIGN KEY ("agreementRevisionId") REFERENCES "EmploymentAgreementRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StageApproval" ADD COLUMN "reviewedSubmissionId" TEXT;
ALTER TABLE "StageApproval" ADD CONSTRAINT "StageApproval_reviewedSubmissionId_fkey"
  FOREIGN KEY ("reviewedSubmissionId") REFERENCES "StageSubmission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- An unset cap preserves uncapped intake. Past interviews and assessments
-- remain intact without attributing a successor from ambiguous history.
ALTER TABLE "HrVacancy" ADD COLUMN "applicationLimit" INTEGER;
ALTER TABLE "HrVacancy" ADD COLUMN "intakeHrFallbackEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "HrVacancy" ADD CONSTRAINT "HrVacancy_applicationLimit_positive"
  CHECK ("applicationLimit" IS NULL OR "applicationLimit" > 0);
CREATE TABLE "HrCandidateIntakePolicy" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "identityMode" TEXT NOT NULL,
  "activeApplicationMode" TEXT NOT NULL,
  "applicationLimitMode" TEXT,
  "approvedByUserId" TEXT NOT NULL,
  "ownerRevision" INTEGER NOT NULL,
  "approvedAt" TIMESTAMP(3) NOT NULL,
  "effectiveFrom" TIMESTAMP(3) NOT NULL,
  "effectiveTo" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "HrCandidateIntakePolicy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HrCandidateIntakePolicy_valid_window" CHECK ("version" > 0 AND ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom"))
);
CREATE UNIQUE INDEX "HrCandidateIntakePolicy_organizationId_version_key"
  ON "HrCandidateIntakePolicy"("organizationId", "version");
ALTER TABLE "HrInterview" ADD COLUMN "replacesInterviewId" TEXT;
CREATE UNIQUE INDEX "HrInterview_replacesInterviewId_key" ON "HrInterview"("replacesInterviewId");
ALTER TABLE "HrAssessment" ADD COLUMN "replacesAssessmentId" TEXT;
CREATE UNIQUE INDEX "HrAssessment_replacesAssessmentId_key" ON "HrAssessment"("replacesAssessmentId");
