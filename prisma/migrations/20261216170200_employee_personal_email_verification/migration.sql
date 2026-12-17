BEGIN;
CREATE TABLE "HrEmployeePersonalEmailVerification" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "recipientEmailDigest" VARCHAR(64) NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "codeHash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "dispatchStatus" TEXT,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "verifiedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "issuedByUserId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HrEmployeePersonalEmailVerification_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HrEmployeePersonalEmailVerification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "HrEmployeePersonalEmailVerification_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "JobApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "HrEmployeePersonalEmailVerification_issuedByUserId_fkey" FOREIGN KEY ("issuedByUserId") REFERENCES "HrUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "HrEmployeePersonalEmailVerification_tokenHash_key" ON "HrEmployeePersonalEmailVerification"("tokenHash");
CREATE INDEX "HrEmployeePersonalEmailVerification_organizationId_applicationId_status_expiresAt_idx" ON "HrEmployeePersonalEmailVerification"("organizationId", "applicationId", "status", "expiresAt");
CREATE INDEX "HrEmployeePersonalEmailVerification_issuedByUserId_createdAt_idx" ON "HrEmployeePersonalEmailVerification"("issuedByUserId", "createdAt");
COMMIT;
