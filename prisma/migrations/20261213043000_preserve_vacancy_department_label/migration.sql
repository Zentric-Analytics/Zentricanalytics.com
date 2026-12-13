-- Preserve the existing careers label without requiring live access to the former organizational catalogue.
ALTER TABLE "HrVacancy" ADD COLUMN "historicalDepartmentLabel" TEXT;
UPDATE "HrVacancy" AS v
SET "historicalDepartmentLabel" = d.name
FROM "HrDepartment" AS d
WHERE v."departmentId" = d.id AND v."organizationId" = d."organizationId";
