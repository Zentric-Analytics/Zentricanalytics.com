CREATE TABLE "HrDepartment" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "description" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "HrDepartment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "HrJobPosition" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "departmentId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "description" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "HrJobPosition_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "HrEmployee"
  ADD COLUMN "departmentId" TEXT,
  ADD COLUMN "jobPositionId" TEXT;

ALTER TABLE "HrVacancy"
  ADD COLUMN "departmentId" TEXT,
  ADD COLUMN "jobPositionId" TEXT;

ALTER TABLE "HrRecruitmentOfferVersion"
  ADD COLUMN "organizationId" TEXT,
  ADD COLUMN "departmentId" TEXT,
  ADD COLUMN "departmentNameSnapshot" TEXT,
  ADD COLUMN "jobPositionId" TEXT,
  ADD COLUMN "jobPositionNameSnapshot" TEXT;

UPDATE "HrRecruitmentOfferVersion" AS version
SET "organizationId" = offer."organizationId"
FROM "HrRecruitmentOffer" AS offer
WHERE version."offerId" = offer."id";

ALTER TABLE "HrRecruitmentOfferVersion"
  ALTER COLUMN "organizationId" SET NOT NULL;

ALTER TABLE "EmploymentAgreement"
  ADD COLUMN "draftVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "draftDigest" TEXT,
  ADD COLUMN "draftAcceptedOfferVersionId" TEXT;

CREATE UNIQUE INDEX "HrDepartment_organizationId_normalizedName_key"
  ON "HrDepartment"("organizationId", "normalizedName");
CREATE UNIQUE INDEX "HrDepartment_id_organizationId_key"
  ON "HrDepartment"("id", "organizationId");
CREATE UNIQUE INDEX "HrRecruitmentOffer_id_organizationId_key"
  ON "HrRecruitmentOffer"("id", "organizationId");
CREATE INDEX "HrDepartment_organizationId_active_name_idx"
  ON "HrDepartment"("organizationId", "active", "name");
CREATE UNIQUE INDEX "HrJobPosition_departmentId_normalizedName_key"
  ON "HrJobPosition"("departmentId", "normalizedName");
CREATE UNIQUE INDEX "HrJobPosition_id_organizationId_departmentId_key"
  ON "HrJobPosition"("id", "organizationId", "departmentId");
CREATE UNIQUE INDEX "HrJobPosition_id_organizationId_key"
  ON "HrJobPosition"("id", "organizationId");
CREATE INDEX "HrJobPosition_organizationId_active_name_idx"
  ON "HrJobPosition"("organizationId", "active", "name");
CREATE INDEX "HrJobPosition_departmentId_active_name_idx"
  ON "HrJobPosition"("departmentId", "active", "name");
CREATE INDEX "HrEmployee_departmentId_idx" ON "HrEmployee"("departmentId");
CREATE INDEX "HrEmployee_jobPositionId_idx" ON "HrEmployee"("jobPositionId");
CREATE INDEX "HrVacancy_departmentId_idx" ON "HrVacancy"("departmentId");
CREATE INDEX "HrVacancy_jobPositionId_idx" ON "HrVacancy"("jobPositionId");
CREATE INDEX "HrRecruitmentOfferVersion_departmentId_idx" ON "HrRecruitmentOfferVersion"("departmentId");
CREATE INDEX "HrRecruitmentOfferVersion_jobPositionId_idx" ON "HrRecruitmentOfferVersion"("jobPositionId");
CREATE UNIQUE INDEX "HrRecruitmentOfferVersion_id_organizationId_key" ON "HrRecruitmentOfferVersion"("id", "organizationId");
CREATE INDEX "HrRecruitmentOfferVersion_organizationId_departmentId_idx" ON "HrRecruitmentOfferVersion"("organizationId", "departmentId");

ALTER TABLE "HrDepartment"
  ADD CONSTRAINT "HrDepartment_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrJobPosition"
  ADD CONSTRAINT "HrJobPosition_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HrJobPosition_departmentId_organizationId_fkey"
  FOREIGN KEY ("departmentId", "organizationId") REFERENCES "HrDepartment"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrEmployee"
  ADD CONSTRAINT "HrEmployee_placement_pair_check"
  CHECK (("departmentId" IS NULL) = ("jobPositionId" IS NULL)),
  ADD CONSTRAINT "HrEmployee_departmentId_organizationId_fkey"
  FOREIGN KEY ("departmentId", "organizationId") REFERENCES "HrDepartment"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HrEmployee_jobPositionId_organizationId_departmentId_fkey"
  FOREIGN KEY ("jobPositionId", "organizationId", "departmentId") REFERENCES "HrJobPosition"("id", "organizationId", "departmentId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrVacancy"
  ADD CONSTRAINT "HrVacancy_placement_pair_check"
  CHECK (("departmentId" IS NULL) = ("jobPositionId" IS NULL)),
  ADD CONSTRAINT "HrVacancy_departmentId_organizationId_fkey"
  FOREIGN KEY ("departmentId", "organizationId") REFERENCES "HrDepartment"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HrVacancy_jobPositionId_organizationId_departmentId_fkey"
  FOREIGN KEY ("jobPositionId", "organizationId", "departmentId") REFERENCES "HrJobPosition"("id", "organizationId", "departmentId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "HrRecruitmentOfferVersion"
  ADD CONSTRAINT "HrRecruitmentOfferVersion_offerId_organizationId_fkey"
  FOREIGN KEY ("offerId", "organizationId") REFERENCES "HrRecruitmentOffer"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "HrRecruitmentOfferVersion_departmentId_organizationId_fkey"
  FOREIGN KEY ("departmentId", "organizationId") REFERENCES "HrDepartment"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "HrRecruitmentOfferVersion_jobPositionId_organizationId_departmentId_fkey"
  FOREIGN KEY ("jobPositionId", "organizationId", "departmentId") REFERENCES "HrJobPosition"("id", "organizationId", "departmentId") ON DELETE RESTRICT ON UPDATE CASCADE;
