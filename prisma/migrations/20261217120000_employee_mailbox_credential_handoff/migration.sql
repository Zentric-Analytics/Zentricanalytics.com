CREATE TABLE "HrMailboxCredentialHandoff" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "mailboxSetupRevision" INTEGER NOT NULL,
  "recipientEmailDigest" VARCHAR(64) NOT NULL,
  "tokenHash" VARCHAR(64) NOT NULL,
  "credentialEnvelope" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HrMailboxCredentialHandoff_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HrMailboxCredentialHandoff_revision_check" CHECK ("mailboxSetupRevision" > 0),
  CONSTRAINT "HrMailboxCredentialHandoff_token_hash_check" CHECK ("tokenHash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "HrMailboxCredentialHandoff_recipient_digest_check" CHECK ("recipientEmailDigest" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "HrMailboxCredentialHandoff_expiry_check" CHECK ("expiresAt" > "createdAt"),
  CONSTRAINT "HrMailboxCredentialHandoff_erasure_state_check" CHECK (
    "credentialEnvelope" IS NOT NULL OR "consumedAt" IS NOT NULL OR "revokedAt" IS NOT NULL
  ),
  CONSTRAINT "HrMailboxCredentialHandoff_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "HrOrganization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "HrMailboxCredentialHandoff_employeeId_fkey"
    FOREIGN KEY ("employeeId") REFERENCES "HrEmployee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "HrMailboxCredentialHandoff_applicationId_fkey"
    FOREIGN KEY ("applicationId") REFERENCES "JobApplication"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "HrMailboxCredentialHandoff_tokenHash_key"
  ON "HrMailboxCredentialHandoff"("tokenHash");
CREATE INDEX "HrMailboxCredentialHandoff_organizationId_employeeId_mailboxSetupRevision_idx"
  ON "HrMailboxCredentialHandoff"("organizationId", "employeeId", "mailboxSetupRevision");
CREATE INDEX "HrMailboxCredentialHandoff_expiresAt_consumedAt_revokedAt_idx"
  ON "HrMailboxCredentialHandoff"("expiresAt", "consumedAt", "revokedAt");

CREATE FUNCTION hr_mailbox_credential_handoff_reference_guard() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "HrEmployee" e
    JOIN "JobApplication" a ON a."id" = NEW."applicationId"
    WHERE e."id" = NEW."employeeId"
      AND e."organizationId" = NEW."organizationId"
      AND e."recruitmentApplicationId" = NEW."applicationId"
      AND a."organizationId" = NEW."organizationId"
  ) THEN
    RAISE EXCEPTION 'Mailbox credential handoff employee and application scope mismatch';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "HrMailboxCredentialHandoff_reference_guard"
  BEFORE INSERT ON "HrMailboxCredentialHandoff"
  FOR EACH ROW EXECUTE FUNCTION hr_mailbox_credential_handoff_reference_guard();

CREATE FUNCTION hr_mailbox_credential_handoff_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
    OR NEW."employeeId" IS DISTINCT FROM OLD."employeeId"
    OR NEW."applicationId" IS DISTINCT FROM OLD."applicationId"
    OR NEW."mailboxSetupRevision" IS DISTINCT FROM OLD."mailboxSetupRevision"
    OR NEW."recipientEmailDigest" IS DISTINCT FROM OLD."recipientEmailDigest"
    OR NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash"
    OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
    OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'Mailbox credential handoff identity is immutable';
  END IF;
  IF OLD."consumedAt" IS NOT NULL AND NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt" THEN
    RAISE EXCEPTION 'Consumed mailbox credentials cannot be restored';
  END IF;
  IF OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt" THEN
    RAISE EXCEPTION 'Revoked mailbox credentials cannot be restored';
  END IF;
  IF NEW."consumedAt" IS NOT NULL AND (OLD."consumedAt" IS NOT NULL OR NEW."credentialEnvelope" IS NOT NULL) THEN
    RAISE EXCEPTION 'Mailbox credential consumption must be single-use and erase ciphertext';
  END IF;
  IF NEW."revokedAt" IS NOT NULL AND NEW."credentialEnvelope" IS NOT NULL THEN
    RAISE EXCEPTION 'Revoked mailbox credentials must erase ciphertext';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "HrMailboxCredentialHandoff_guard"
  BEFORE UPDATE ON "HrMailboxCredentialHandoff"
  FOR EACH ROW EXECUTE FUNCTION hr_mailbox_credential_handoff_guard();
