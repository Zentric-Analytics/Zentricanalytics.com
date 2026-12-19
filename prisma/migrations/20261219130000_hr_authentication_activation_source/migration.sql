BEGIN;

-- Attribute readiness transitions initiated after the employee's successful
-- authentication, without conflating them with manual operator activation.
ALTER TABLE "HrEmployeeStatusHistory"
  DROP CONSTRAINT "HrEmployeeStatusHistory_actor_source_check";

ALTER TABLE "HrEmployeeStatusHistory"
  ADD CONSTRAINT "HrEmployeeStatusHistory_actor_source_check" CHECK (
    ("source" = 'USER' AND "changedById" IS NOT NULL)
    OR ("source" = 'SCHEDULED_JOB' AND "changedById" IS NULL)
    OR ("source" = 'AUTHENTICATION' AND "changedById" IS NOT NULL)
  );

COMMIT;
