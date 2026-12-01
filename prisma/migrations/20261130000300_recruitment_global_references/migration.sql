-- Globally unique public references require global allocation. Preserve every
-- existing record/reference and all historical organization counters.
CREATE TABLE "HrRecruitmentGlobalNumberSequence" (
  "kind" TEXT NOT NULL,
  "year" INTEGER NOT NULL,
  "lastValue" BIGINT NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "HrRecruitmentGlobalNumberSequence_pkey" PRIMARY KEY ("kind", "year")
);

INSERT INTO "HrRecruitmentGlobalNumberSequence" ("kind", "year", "lastValue", "updatedAt")
SELECT kind, year, MAX(value), CURRENT_TIMESTAMP FROM (
  SELECT kind, year, "lastValue"::BIGINT AS value FROM "HrRecruitmentNumberSequence"
    WHERE kind IN ('APPLICANT', 'APPLICATION')
  UNION ALL
  SELECT 'VACANCY', year, "lastValue"::BIGINT FROM "HrVacancyNumberSequence"
  UNION ALL
  SELECT 'APPLICANT', substring("applicantNumber" FROM '^APP-([0-9]{4})-[0-9]+$')::INTEGER,
    substring("applicantNumber" FROM '^APP-[0-9]{4}-([0-9]+)$')::BIGINT
    FROM "Applicant" WHERE "applicantNumber" ~ '^APP-[0-9]{4}-[0-9]+$'
  UNION ALL
  SELECT 'APPLICATION', substring(reference FROM '^APL-([0-9]{4})-[0-9]+$')::INTEGER,
    substring(reference FROM '^APL-[0-9]{4}-([0-9]+)$')::BIGINT
    FROM (
      SELECT "applicationId" AS reference FROM "JobApplication"
      UNION ALL SELECT "applicationReference" FROM "JobApplication"
    ) refs WHERE reference ~ '^APL-[0-9]{4}-[0-9]+$'
  UNION ALL
  SELECT 'VACANCY', substring("vacancyNumber" FROM '^VAC-([0-9]{4})-[0-9]+$')::INTEGER,
    substring("vacancyNumber" FROM '^VAC-[0-9]{4}-([0-9]+)$')::BIGINT
    FROM "HrVacancy" WHERE "vacancyNumber" ~ '^VAC-[0-9]{4}-[0-9]+$'
) existing GROUP BY kind, year;
