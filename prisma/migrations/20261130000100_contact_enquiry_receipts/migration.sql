-- Additive only. Apply only in a separately authorized deployment window.
CREATE TABLE "ContactEnquiry" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "contentHash" TEXT NOT NULL,
  "payloadEncrypted" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "providerMessageId" TEXT,
  "failureReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ContactEnquiry_status_check" CHECK ("status" IN ('DISPATCHING', 'ACCEPTED', 'HELD', 'UNCERTAIN', 'FAILED'))
);
CREATE INDEX "ContactEnquiry_status_createdAt_idx" ON "ContactEnquiry"("status", "createdAt");
