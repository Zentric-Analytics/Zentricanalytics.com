-- A policy must originate in a recorded authenticated professional review.
-- No existing receipt, grant, policy approval or history is fabricated.
BEGIN;
CREATE TABLE "ContactRetentionReview" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "reviewedById" TEXT NOT NULL,
  "policyProposal" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ContactRetentionReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ContactRetentionReview_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ContactRetentionReview_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "HrUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
ALTER TABLE "ContactRetentionPolicy" ADD COLUMN "reviewId" TEXT;
CREATE UNIQUE INDEX "ContactRetentionPolicy_reviewId_key" ON "ContactRetentionPolicy"("reviewId");
ALTER TABLE "ContactRetentionPolicy" ADD CONSTRAINT "ContactRetentionPolicy_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "ContactRetentionReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
COMMIT;
