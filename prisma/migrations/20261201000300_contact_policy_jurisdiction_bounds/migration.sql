-- Retain Nigeria's qualified-exception requirement for sub-jurisdiction tags.
-- No retention duration is silently changed and no data is deleted.
BEGIN;
ALTER TABLE "ContactRetentionPolicy" DROP CONSTRAINT "ContactRetentionPolicy_policy_check";
ALTER TABLE "ContactRetentionPolicy" ADD CONSTRAINT "ContactRetentionPolicy_policy_check" CHECK (
  months BETWEEN 1 AND 120 AND version > 0
  AND "jurisdictionCode" ~ '^[A-Z]{2}(-[A-Z0-9]{1,12})?$'
  AND "anchor" IN ('PURPOSE_COMPLETION','LATER_HANDLING')
  AND "qualifiedReviewedById" <> "independentApprovedById"
  AND ("jurisdictionCode" !~ '^NG($|-)' OR (months <= 6 AND "anchor"='PURPOSE_COMPLETION') OR "exceptionRef" IS NOT NULL)
);
COMMIT;
