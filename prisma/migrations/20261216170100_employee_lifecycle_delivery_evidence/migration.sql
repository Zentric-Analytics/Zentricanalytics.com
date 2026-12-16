-- Add lightweight mailbox verification and authenticated provider event evidence.
-- Historical DELIVERED outbox states were written at API acceptance time. They
-- are reclassified as DELIVERY_UNCONFIRMED; no delivery evidence is fabricated.
-- Immutable delivery-attempt rows are intentionally retained as invocation evidence.
BEGIN;

ALTER TABLE "HrEmailOutbox" DROP CONSTRAINT "HrEmailOutbox_v1_shape_check";
ALTER TABLE "HrEmailOutbox" ADD CONSTRAINT "HrEmailOutbox_v1_shape_check" CHECK (
  "safetyContractVersion" IS NULL OR ((
    "dispatchPhase" IS NOT NULL
    AND "attemptCount" BETWEEN 0 AND 100
    AND (
      ("status" = 'PROCESSING' AND "claimId" IS NOT NULL
        AND "claimId" ~ '^[A-Za-z0-9_-]{1,128}$'
        AND "claimedAt" IS NOT NULL AND "claimExpiresAt" IS NOT NULL
        AND "claimExpiresAt" > "claimedAt")
      OR ("status" <> 'PROCESSING' AND "claimId" IS NULL
        AND "claimedAt" IS NULL AND "claimExpiresAt" IS NULL)
    )
    AND (("status" IN ('PENDING', 'FAILED') AND "dispatchPhase" = 'NONE')
      OR ("status" NOT IN ('PENDING', 'FAILED')))
    AND (
      ("dispatchPhase" = 'NONE' AND "dispatchId" IS NULL)
      OR ("dispatchPhase" <> 'NONE' AND "dispatchId" IS NOT NULL
        AND "dispatchId" ~ '^[A-Za-z0-9_-]{1,128}$')
    )
    AND ("dispatchPhase" <> 'ATTEMPTED' OR "attemptCount" > 0)
    AND (
      ("status" = 'HELD' AND "holdReason" IS NOT NULL AND "heldAt" IS NOT NULL
        AND "holdPolicyRevision" IS NOT NULL AND length(btrim("holdPolicyRevision")) > 0)
      OR ("status" <> 'HELD' AND "holdReason" IS NULL AND "heldAt" IS NULL
        AND "holdPolicyRevision" IS NULL AND "reviewDueAt" IS NULL)
    )
    AND ("reviewDueAt" IS NULL OR "reviewDueAt" >= "heldAt")
    AND ("status" <> 'HELD' OR "dispatchPhase" <> 'ATTEMPTED'
      OR "holdReason" IN ('PROVIDER_OUTCOME_UNCERTAIN', 'LEGACY_PROCESSING_REVIEW_REQUIRED'))
    AND ("holdReason" IS DISTINCT FROM 'PRE_INVOCATION_CANCELLED' OR "dispatchPhase" = 'RESERVED')
    AND ("status" NOT IN ('PROVIDER_ACCEPTED', 'DELIVERY_UNCONFIRMED', 'DELAYED', 'BOUNCED', 'PROVIDER_FAILED', 'DELIVERED')
      OR ("dispatchPhase" = 'ATTEMPTED' AND "providerAcceptedAt" IS NOT NULL AND "provider" = 'resend'))
    AND ("providerAcceptedAt" IS NULL OR "status" IN ('PROVIDER_ACCEPTED', 'DELIVERY_UNCONFIRMED', 'DELAYED', 'BOUNCED', 'PROVIDER_FAILED', 'DELIVERED'))
    AND (
      ("template" = 'hr-account-invitation' AND "invitationId" IS NOT NULL
        AND "resetChallengeId" IS NULL AND "messageExpiresAt" IS NOT NULL)
      OR ("template" = 'hr-password-reset' AND "resetChallengeId" IS NOT NULL
        AND "invitationId" IS NULL AND "messageExpiresAt" IS NOT NULL)
      OR ("template" NOT IN ('hr-account-invitation', 'hr-password-reset')
        AND "invitationId" IS NULL AND "resetChallengeId" IS NULL)
    )
  ) IS TRUE)
);

-- Preserve all ordinary update protections, while allowing exactly the known
-- legacy label correction and subsequent provider-event state transitions.
CREATE OR REPLACE FUNCTION hr_email_safety_update_guard() RETURNS trigger AS $$
BEGIN
  IF OLD."safetyContractVersion" IS NULL AND NEW."safetyContractVersion" = 1 THEN
    IF NEW."attemptCount" IS DISTINCT FROM OLD."attemptCount"
      OR NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
      OR NEW."recipient" IS DISTINCT FROM OLD."recipient"
      OR NEW."payload" IS DISTINCT FROM OLD."payload"
      OR NEW."template" IS DISTINCT FROM OLD."template"
      OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN
      RAISE EXCEPTION 'Legacy email classification must preserve message and counters';
    END IF;
  END IF;
  IF OLD."safetyContractVersion" = 1 THEN
    IF NEW."safetyContractVersion" IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'Email safety contract downgrade prohibited';
    END IF;
    IF NEW."version" <> OLD."version" + 1 THEN
      RAISE EXCEPTION 'Email safety version must advance once';
    END IF;
    IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
      OR NEW."recipient" IS DISTINCT FROM OLD."recipient"
      OR NEW."payload" IS DISTINCT FROM OLD."payload"
      OR NEW."template" IS DISTINCT FROM OLD."template"
      OR NEW."subject" IS DISTINCT FROM OLD."subject"
      OR NEW."invitationId" IS DISTINCT FROM OLD."invitationId"
      OR NEW."resetChallengeId" IS DISTINCT FROM OLD."resetChallengeId"
      OR NEW."messageExpiresAt" IS DISTINCT FROM OLD."messageExpiresAt"
      OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN
      RAISE EXCEPTION 'Email message identity is immutable';
    END IF;
    IF OLD."status" = 'DELIVERED' AND NOT (
      NEW."status" = 'DELIVERY_UNCONFIRMED'
      AND NEW."providerAcceptedAt" IS NOT DISTINCT FROM COALESCE(OLD."providerAcceptedAt", OLD."deliveredAt")
      AND NEW."deliveredAt" IS NULL
    ) THEN
      RAISE EXCEPTION 'Terminal email records cannot transition';
    END IF;
    IF OLD."status" IN ('ABANDONED', 'BOUNCED', 'PROVIDER_FAILED') THEN
      RAISE EXCEPTION 'Terminal email records cannot transition';
    END IF;
    IF OLD."status" = 'HELD' AND NEW."status" NOT IN ('HELD', 'PENDING') THEN
      RAISE EXCEPTION 'Held email requires a separate release before processing';
    END IF;
    IF OLD."status" = 'PROCESSING' AND OLD."dispatchPhase" = 'RESERVED'
      AND NEW."status" = 'PROCESSING' AND NEW."dispatchPhase" = 'ATTEMPTED' THEN
      IF NEW."attemptCount" <> OLD."attemptCount" + 1 THEN
        RAISE EXCEPTION 'Email invocation boundary requires one attempt';
      END IF;
    ELSIF NEW."attemptCount" <> OLD."attemptCount" THEN
      RAISE EXCEPTION 'Email attempt counter changes only at invocation boundary';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- This conversion corrects only the historical provider-acceptance label.
-- Attempts remain immutable and historical rows are not otherwise rewritten.
UPDATE "HrEmailOutbox"
SET "providerAcceptedAt" = COALESCE("providerAcceptedAt", "deliveredAt"),
    "status" = 'DELIVERY_UNCONFIRMED',
    "deliveredAt" = NULL,
    "version" = "version" + 1
WHERE "status" = 'DELIVERED';

CREATE OR REPLACE FUNCTION hr_email_safety_update_guard() RETURNS trigger AS $$
BEGIN
  IF OLD."safetyContractVersion" IS NULL AND NEW."safetyContractVersion" = 1 THEN
    IF NEW."attemptCount" IS DISTINCT FROM OLD."attemptCount"
      OR NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
      OR NEW."recipient" IS DISTINCT FROM OLD."recipient"
      OR NEW."payload" IS DISTINCT FROM OLD."payload"
      OR NEW."template" IS DISTINCT FROM OLD."template"
      OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN
      RAISE EXCEPTION 'Legacy email classification must preserve message and counters';
    END IF;
  END IF;
  IF OLD."safetyContractVersion" = 1 THEN
    IF NEW."safetyContractVersion" IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Email safety contract downgrade prohibited'; END IF;
    IF NEW."version" <> OLD."version" + 1 THEN RAISE EXCEPTION 'Email safety version must advance once'; END IF;
    IF NEW."organizationId" IS DISTINCT FROM OLD."organizationId"
      OR NEW."recipient" IS DISTINCT FROM OLD."recipient" OR NEW."payload" IS DISTINCT FROM OLD."payload"
      OR NEW."template" IS DISTINCT FROM OLD."template" OR NEW."subject" IS DISTINCT FROM OLD."subject"
      OR NEW."invitationId" IS DISTINCT FROM OLD."invitationId" OR NEW."resetChallengeId" IS DISTINCT FROM OLD."resetChallengeId"
      OR NEW."messageExpiresAt" IS DISTINCT FROM OLD."messageExpiresAt" OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey" THEN
      RAISE EXCEPTION 'Email message identity is immutable';
    END IF;
    IF OLD."status" IN ('DELIVERED', 'BOUNCED', 'PROVIDER_FAILED', 'ABANDONED') THEN RAISE EXCEPTION 'Terminal email records cannot transition'; END IF;
    IF OLD."status" = 'HELD' AND NEW."status" NOT IN ('HELD', 'PENDING') THEN RAISE EXCEPTION 'Held email requires a separate release before processing'; END IF;
    IF OLD."status" = 'PROCESSING' AND OLD."dispatchPhase" = 'RESERVED' AND NEW."status" = 'PROCESSING' AND NEW."dispatchPhase" = 'ATTEMPTED' THEN
      IF NEW."attemptCount" <> OLD."attemptCount" + 1 THEN RAISE EXCEPTION 'Email invocation boundary requires one attempt'; END IF;
    ELSIF NEW."attemptCount" <> OLD."attemptCount" THEN
      RAISE EXCEPTION 'Email attempt counter changes only at invocation boundary';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE "HrEmployee"
  ADD COLUMN "mailboxLoginUrl" VARCHAR(2048),
  ADD COLUMN "mailboxInstructions" VARCHAR(1000),
  ADD COLUMN "mailboxSetupRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "mailboxVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "mailboxVerifiedById" TEXT,
  ADD COLUMN "mailboxVerifiedEmail" VARCHAR(180),
  ADD CONSTRAINT "HrEmployee_mailboxVerifiedById_fkey"
    FOREIGN KEY ("mailboxVerifiedById") REFERENCES "HrUser"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "HrEmployee_mailbox_verification_complete_check"
    CHECK (("mailboxVerifiedAt" IS NULL AND "mailboxVerifiedById" IS NULL AND "mailboxVerifiedEmail" IS NULL)
        OR ("mailboxVerifiedAt" IS NOT NULL AND "mailboxVerifiedById" IS NOT NULL AND "mailboxVerifiedEmail" IS NOT NULL));
CREATE INDEX "HrEmployee_mailboxVerifiedById_idx" ON "HrEmployee"("mailboxVerifiedById");

CREATE TABLE "HrEmailProviderEvent" (
  "id" TEXT NOT NULL,
  "providerEventId" VARCHAR(128) NOT NULL,
  "providerMessageId" VARCHAR(256) NOT NULL,
  "eventType" VARCHAR(64) NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "outboxId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  CONSTRAINT "HrEmailProviderEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "HrEmailProviderEvent_providerEventId_key" UNIQUE ("providerEventId"),
  CONSTRAINT "HrEmailProviderEvent_outboxId_organizationId_fkey"
    FOREIGN KEY ("outboxId", "organizationId") REFERENCES "HrEmailOutbox"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX "HrEmailProviderEvent_outboxId_occurredAt_idx" ON "HrEmailProviderEvent"("outboxId", "occurredAt");
CREATE INDEX "HrEmailProviderEvent_providerMessageId_occurredAt_idx" ON "HrEmailProviderEvent"("providerMessageId", "occurredAt");

COMMIT;
