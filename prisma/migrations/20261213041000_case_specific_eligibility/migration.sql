-- Keep the original evidence shapes readable and allow new exact document reviews without a policy ID.
ALTER TABLE "HrRecruitmentEvidenceDecision" DROP CONSTRAINT "HrRecruitmentEvidenceDecision_reference_check",
  ADD CONSTRAINT "HrRecruitmentEvidenceDecision_reference_check" CHECK (
    ("inspectionId" IS NOT NULL AND "submissionId" IS NULL)
    OR ("policyId" IS NULL AND "inspectionId" IS NULL AND "submissionId" IS NOT NULL AND "stageApprovalId" IS NOT NULL)
  );
