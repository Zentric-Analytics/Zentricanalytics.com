-- Keep independent historical decisions valid and permit the new primary-administrator decision.
ALTER TABLE "HrFinalHiringDecision" DROP CONSTRAINT "HrFinalHiringDecision_type_check",
  ADD CONSTRAINT "HrFinalHiringDecision_type_check" CHECK (
    ("kind" = 'COMPANY' AND "checklistSubmissionId" IS NULL)
    OR ("kind" = 'FINAL_HR' AND "checklistSubmissionId" IS NOT NULL AND "delegationId" IS NULL)
    OR ("kind" = 'PRIMARY' AND "checklistSubmissionId" IS NOT NULL AND "delegationId" IS NULL AND "ownerRevision" = 0)
  );
ALTER TABLE "HrPreHireConversion" DROP CONSTRAINT "HrPreHireConversion_paired_decisions_check",
  ADD CONSTRAINT "HrPreHireConversion_paired_decisions_check" CHECK (
    "companyApprovalId" IS NULL
    OR ("finalHrApprovalId" IS NOT NULL AND "companyApprovalId" <> "finalHrApprovalId")
  );
