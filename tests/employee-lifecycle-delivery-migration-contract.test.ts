import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "./offline-test-api.mjs";

const read = (path: string) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const enumMigration = read("prisma/migrations/20261216170000_employee_lifecycle_delivery_states/migration.sql");
const evidenceMigration = read("prisma/migrations/20261216170100_employee_lifecycle_delivery_evidence/migration.sql");
const attemptsHardening = read("prisma/migrations/20260730070000_hrms_production_hardening/migration.sql");
const webhook = read("src/app/api/webhooks/resend/route.ts");

describe("employee lifecycle delivery release contract", () => {
  it("isolates enum additions before dependent SQL uses the values", () => {
    assert.match(enumMigration, /^--[\s\S]*ALTER TYPE "HrOutboxStatus" ADD VALUE 'PROVIDER_ACCEPTED';[\s\S]*ADD VALUE 'DELIVERY_UNCONFIRMED';[\s\S]*ADD VALUE 'DELAYED';[\s\S]*ADD VALUE 'BOUNCED';[\s\S]*ADD VALUE 'PROVIDER_FAILED';\s*$/);
    assert.doesNotMatch(enumMigration, /\b(UPDATE|CREATE|ALTER TABLE)\b/);
  });
  it("widens the immutable queue contract and truthfully reclassifies old acceptance labels", () => {
    assert.match(evidenceMigration, /DROP CONSTRAINT "HrEmailOutbox_v1_shape_check"/);
    assert.match(evidenceMigration, /ADD CONSTRAINT "HrEmailOutbox_v1_shape_check"/);
    assert.match(evidenceMigration, /SET "providerAcceptedAt" = COALESCE\("providerAcceptedAt", "deliveredAt"\)/);
    assert.match(evidenceMigration, /"status" = 'DELIVERY_UNCONFIRMED'/);
    assert.match(evidenceMigration, /"deliveredAt" = NULL/);
    assert.match(evidenceMigration, /Terminal email records cannot transition/);
    assert.match(attemptsHardening, /BEFORE UPDATE OR DELETE ON "HrEmailDeliveryAttempt"/);
    assert.doesNotMatch(evidenceMigration, /UPDATE\s+"HrEmailDeliveryAttempt"|DROP TRIGGER/i);
  });
  it("binds authenticated provider evidence to staging and the exact message recipient", () => {
    assert.match(webhook, /process\.env\.APP_ENV !== "staging"/);
    assert.match(webhook, /process\.env\.RENDER_SERVICE_ID !== stagingServiceId/);
    assert.match(webhook, /verifyResendWebhookSignature/);
    assert.match(webhook, /providerMessageId/);
    assert.match(webhook, /normalizeHrEmail\(outbox\.recipient\)/);
    assert.match(webhook, /providerEventId: eventId/);
  });
});
