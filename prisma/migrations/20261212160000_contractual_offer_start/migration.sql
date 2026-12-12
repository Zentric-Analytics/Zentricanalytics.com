-- Metadata-only expansion. Existing contract and activation snapshots remain unchanged.
BEGIN;
SET LOCAL lock_timeout = '1500ms';
SET LOCAL statement_timeout = '5000ms';

ALTER TABLE "HrRecruitmentOfferVersion"
    ALTER COLUMN "startDate" DROP NOT NULL,
    DROP CONSTRAINT "HrRecruitmentOfferVersion_start_snapshot_check",
    ADD CONSTRAINT "HrRecruitmentOfferVersion_start_snapshot_check" CHECK (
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
    ) NOT VALID;
COMMIT;
