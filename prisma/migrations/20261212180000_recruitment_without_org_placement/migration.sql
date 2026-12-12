BEGIN;
SET LOCAL lock_timeout = '1500ms';
SET LOCAL statement_timeout = '5000ms';

-- Keep the historical placement and routing references. New vacancies use a
-- named, permission-checked HR reviewer instead of a department and team.
ALTER TABLE "HrVacancy"
    ALTER COLUMN "departmentId" DROP NOT NULL,
    ALTER COLUMN "hiringTeamId" DROP NOT NULL,
    ALTER COLUMN "responsibleHrTeamId" DROP NOT NULL,
    ADD CONSTRAINT "HrVacancy_routing_shape_check" CHECK (
      ("departmentId" IS NOT NULL AND "hiringTeamId" IS NOT NULL AND "responsibleHrTeamId" IS NOT NULL)
      OR ("departmentId" IS NULL AND "hiringTeamId" IS NULL AND "responsibleHrTeamId" IS NULL AND "responsibleHrUserId" IS NOT NULL)
    ) NOT VALID;

ALTER TABLE "HrApplicationReviewTask" ALTER COLUMN "hiringTeamId" DROP NOT NULL;

-- Historical starts keep their existing shape. A contractual Offer keeps the
-- employer and workplace on the immutable version, with no policy or seat IDs.
ALTER TABLE "HrRecruitmentOfferVersion"
    ADD COLUMN "employerName" TEXT,
    ADD COLUMN "workplaceCountry" TEXT,
    ALTER COLUMN "departmentId" DROP NOT NULL,
    ALTER COLUMN "legalEntityId" DROP NOT NULL,
    DROP CONSTRAINT "HrRecruitmentOfferVersion_start_snapshot_check",
    ADD CONSTRAINT "HrRecruitmentOfferVersion_start_snapshot_check" CHECK (
      ("employerName" IS NOT NULL AND length(btrim("employerName")) > 1
         AND "workplaceCountry" IS NOT NULL AND "workplaceCountry" ~ '^[A-Z]{2}$'
         AND "location" IS NOT NULL AND length(btrim("location")) > 1
         AND "departmentId" IS NULL AND "positionId" IS NULL AND "gradeId" IS NULL
         AND "legalEntityId" IS NULL AND "managerId" IS NULL AND "startWorksiteId" IS NULL
         AND "startPolicyId" IS NULL AND "startLateMode" IS NULL AND "startGraceMinutes" IS NULL
         AND "startKind" IS NOT NULL AND "startLocalDate" IS NOT NULL AND "startTimezone" IS NOT NULL
         AND (("startKind" = 'DATE_ONLY' AND "startLocalTime" IS NULL AND "startDate" IS NULL)
           OR ("startKind" = 'DATE_TIME' AND "startLocalTime" IS NOT NULL AND "startDate" IS NOT NULL)))
      OR ("employerName" IS NULL AND "workplaceCountry" IS NULL AND "departmentId" IS NOT NULL AND "legalEntityId" IS NOT NULL AND (
        ("startKind" IS NULL AND "startDate" IS NOT NULL)
        OR (
            "startKind" IS NOT NULL AND "startKind" IN ('DATE_ONLY', 'DATE_TIME')
            AND "startLocalDate" IS NOT NULL AND "startTimezone" IS NOT NULL AND "startWorksiteId" IS NOT NULL
            AND ("startKind" <> 'DATE_TIME' OR ("startLocalTime" IS NOT NULL AND "startDate" IS NOT NULL))
            AND (
                ("startPolicyId" IS NOT NULL AND "startDate" IS NOT NULL
                    AND "startLateMode" IS NOT NULL AND "startLateMode" IN ('RUN_WHEN_READY', 'MANUAL_REVIEW')
                    AND "startGraceMinutes" IS NOT NULL AND "startGraceMinutes" >= 0)
                OR ("startPolicyId" IS NULL AND "startLateMode" IS NULL AND "startGraceMinutes" IS NULL
                    AND ("startKind" <> 'DATE_ONLY' OR ("startDate" IS NULL AND "startLocalTime" IS NULL)))
            )
        )

      ))
    ) NOT VALID;

ALTER TABLE "Offer" ALTER COLUMN "startDate" DROP NOT NULL;

ALTER TABLE "HrRecruitmentHandover" ALTER COLUMN "assignedHrTeamId" DROP NOT NULL;
ALTER TABLE "HrPreHireConversion" ALTER COLUMN "lifecycleInstanceId" DROP NOT NULL;

-- Organization-wide jurisdiction rules are distinct from historical employer rules.
ALTER TABLE "HrRecruitmentVerificationPolicy" ALTER COLUMN "legalEntityId" DROP NOT NULL;
CREATE UNIQUE INDEX "HrRecruitmentVerificationPolicy_company_country_revision_key"
    ON "HrRecruitmentVerificationPolicy" ("organizationId", "countryCode", "revision")
    WHERE "legalEntityId" IS NULL;

COMMIT;
