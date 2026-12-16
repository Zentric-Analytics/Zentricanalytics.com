import type { Prisma, PrismaClient } from "@prisma/client";

import { evaluateRecruitmentEmailPolicy } from "../../email-runtime-policy.mjs";
import { queuedRecruitmentTemplates, contextualRecruitmentTemplates, recruitmentScopeField, recruitmentScopeVersion } from "./recruitment-email-scope.mjs";

type OutboxClient = PrismaClient | Prisma.TransactionClient;
const forbiddenPayloadKey = /password|token|salary|bank|account|identity/i;
const mandatoryEmailTemplates = new Set(["hr-account-invitation", "hr-password-reset", "hr-password-reset-complete", "hr-mailbox-welcome"]);

export function assertSafeOutboxPayload(payload: Record<string, unknown>) {
  const keys = (value: unknown): string[] => value && typeof value === "object" ? Object.entries(value).flatMap(([key, child]) => [key, ...keys(child)]) : [];
  const forbidden = keys(payload).find((key) => forbiddenPayloadKey.test(key));
  if (forbidden) throw new Error(`Sensitive outbox payload key is not allowed: ${forbidden}`);
}

export async function enqueueHrEmail(client: OutboxClient, input: {
  organizationId: string; recipient: string; template: string; subject: string;
  payload: Record<string, unknown>; idempotencyKey: string;
  recruitmentContext?: boolean;
  invitationId?: string; resetChallengeId?: string; messageExpiresAt?: Date;
}) {
  assertSafeOutboxPayload(input.payload);
  if (Object.hasOwn(input.payload, recruitmentScopeField)) throw new Error("OUTBOX_SCOPE_FIELD_RESERVED");
  const { recruitmentContext, ...message } = input;
  const recruitmentPolicy = (queuedRecruitmentTemplates.includes(input.template) ||
    (recruitmentContext && contextualRecruitmentTemplates.includes(input.template)))
    ? evaluateRecruitmentEmailPolicy(process.env, input.recipient) : null;
  const payload = recruitmentPolicy?.reasonCode === "STAGING_RECRUITMENT_RECIPIENT_ELIGIBLE"
    ? { ...input.payload, [recruitmentScopeField]: recruitmentScopeVersion } : input.payload;
  if (!input.organizationId) throw new Error('OUTBOX_ORGANIZATION_REQUIRED');
  if (input.template === 'hr-account-invitation' && (!input.invitationId || !input.messageExpiresAt)
    || input.template === 'hr-password-reset' && (!input.resetChallengeId || !input.messageExpiresAt)) throw new Error('OUTBOX_CREDENTIAL_REFERENCE_REQUIRED');
  const recipientUser = await client.hrUser.findFirst({
    where: { organizationId: input.organizationId, email: input.recipient.toLowerCase() },
    select: { id: true },
  });
  const preference = recipientUser ? await client.hrNotificationPreference.findUnique({
    where: { userId_category: { userId: recipientUser.id, category: input.template } },
  }) : null;
  const email = preference?.emailEnabled === false && !mandatoryEmailTemplates.has(input.template) ? null : await client.hrEmailOutbox.upsert({
    where: { idempotencyKey: input.idempotencyKey },
    update: {},
    create: { ...message, safetyContractVersion: 1, dispatchPhase: 'NONE', payload: payload as Prisma.InputJsonValue },
  });
  if (email && (email.organizationId !== input.organizationId || email.template !== input.template || email.recipient.trim().toLowerCase() !== input.recipient.trim().toLowerCase())) throw new Error('OUTBOX_IDEMPOTENCY_SCOPE_CONFLICT');
  if (recipientUser && preference?.inAppEnabled !== false) {
    await client.hrNotification.upsert({
      where: { idempotencyKey: input.idempotencyKey },
      update: {},
      create: {
        organizationId: input.organizationId,
        userId: recipientUser.id,
        category: input.template,
        title: input.subject,
        body: "Sign in to the HR workspace to review this update securely.",
        idempotencyKey: input.idempotencyKey,
      },
    });
  }
  return email;
}
