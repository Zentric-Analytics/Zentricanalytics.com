import { verifyResendWebhookSignature } from "@/lib/hr/notifications/resend-webhook";
import { prisma } from "@/lib/prisma";
import { normalizeHrEmail } from "@/lib/hr/auth/crypto";
import { appendHrAudit } from "@/lib/hr/audit";

const stagingServiceId = "srv-d8s6ovvavr4c73fctksg";
const handledEvents = new Set(["email.sent", "email.delivered", "email.delivery_delayed", "email.bounced", "email.failed", "email.suppressed"]);
const eventPriority: Record<string, number> = { "email.sent": 0, "email.delivery_delayed": 1, "email.bounced": 2, "email.failed": 2, "email.suppressed": 2, "email.delivered": 3 };

function response(status: number) { return new Response(null, { status, headers: { "Cache-Control": "no-store" } }); }

export async function POST(request: Request) {
  // This endpoint is deliberately staging-bound; production requires its own
  // separately reviewed event secret and provider endpoint configuration.
  if (process.env.APP_ENV !== "staging" || process.env.RENDER_SERVICE_ID !== stagingServiceId || process.env.RENDER_GIT_BRANCH !== "dev") return response(404);
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return response(503);
  const eventId = request.headers.get("svix-id") ?? "";
  const timestamp = request.headers.get("svix-timestamp") ?? "";
  const signature = request.headers.get("svix-signature") ?? "";
  const rawBody = await request.text();
  if (rawBody.length > 256_000 || !verifyResendWebhookSignature({ rawBody, eventId, timestamp, signature, secret })) return response(400);

  let body: unknown;
  try { body = JSON.parse(rawBody); } catch { return response(400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return response(400);
  const envelope = body as { type?: unknown; created_at?: unknown; data?: unknown };
  if (typeof envelope.type !== "string" || !handledEvents.has(envelope.type)) return response(204);
  const eventType = envelope.type;
  if (typeof envelope.created_at !== "string" || !envelope.data || typeof envelope.data !== "object" || Array.isArray(envelope.data)) return response(400);
  const data = envelope.data as { email_id?: unknown; to?: unknown };
  if (typeof data.email_id !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(data.email_id)) return response(400);
  const providerMessageId = data.email_id;
  const occurredAt = new Date(envelope.created_at);
  if (!Number.isFinite(occurredAt.getTime())) return response(400);
  const recipients = Array.isArray(data.to) ? data.to.filter((item): item is string => typeof item === "string").map(normalizeHrEmail) :
    typeof data.to === "string" ? [normalizeHrEmail(data.to)] : [];
  if (!recipients.length) return response(400);

  try {
    await prisma.$transaction(async tx => {
      if (await tx.hrEmailProviderEvent.findUnique({ where: { providerEventId: eventId }, select: { id: true } })) return;
      await tx.$queryRaw`SELECT id FROM "HrEmailOutbox" WHERE "providerMessageId" = ${providerMessageId} AND "provider" = 'resend' FOR UPDATE`;
      const outbox = await tx.hrEmailOutbox.findFirst({ where: { provider: "resend", providerMessageId }, select: {
        id: true, organizationId: true, recipient: true, status: true, providerAcceptedAt: true, deliveredAt: true, attemptCount: true, version: true,
      } });
      if (!outbox || !recipients.includes(normalizeHrEmail(outbox.recipient)) || !["PROVIDER_ACCEPTED", "DELIVERY_UNCONFIRMED", "DELAYED", "DELIVERED", "BOUNCED", "PROVIDER_FAILED"].includes(outbox.status)) {
        throw new Error("EVENT_NOT_BOUND_TO_STAGING_OUTBOX");
      }
      const previous = await tx.hrEmailProviderEvent.findFirst({ where: { outboxId: outbox.id }, orderBy: [{ occurredAt: "desc" }, { receivedAt: "desc" }], select: { eventType: true, occurredAt: true } });
      await tx.hrEmailProviderEvent.create({ data: { providerEventId: eventId, providerMessageId,
        eventType, occurredAt, outboxId: outbox.id, organizationId: outbox.organizationId } });
      if (["DELIVERED", "BOUNCED", "PROVIDER_FAILED"].includes(outbox.status)) return;
      if (previous && (occurredAt < previous.occurredAt || (occurredAt.getTime() === previous.occurredAt.getTime() &&
          eventPriority[eventType] <= eventPriority[previous.eventType]))) return;
      if (outbox.deliveredAt && eventType !== "email.delivered") return;
      const nextStatus = eventType === "email.delivered" ? "DELIVERED" :
        eventType === "email.delivery_delayed" ? "DELAYED" :
        eventType === "email.bounced" ? "BOUNCED" :
        eventType === "email.failed" || eventType === "email.suppressed" ? "PROVIDER_FAILED" : "PROVIDER_ACCEPTED";
      const update = await tx.hrEmailOutbox.updateMany({ where: { id: outbox.id, organizationId: outbox.organizationId, providerMessageId, version: outbox.version }, data: {
        status: nextStatus, deliveredAt: nextStatus === "DELIVERED" ? occurredAt : null,
        version: { increment: 1 },
        lastError: nextStatus === "BOUNCED" ? "PROVIDER_REPORTED_BOUNCE" : nextStatus === "PROVIDER_FAILED" ? "PROVIDER_REPORTED_FAILURE" : null,
      } });
      if (update.count !== 1) throw new Error("OUTBOX_EVENT_UPDATE_LOST");
      await appendHrAudit(tx, { organizationId: outbox.organizationId, actorRole: "RESEND_WEBHOOK", entityType: "HrEmailOutbox", entityId: outbox.id,
        action: `hr.email.provider_event.${eventType.replaceAll(".", "_")}`,
        previousValues: { status: outbox.status }, newValues: { status: nextStatus, occurredAt, providerMessageId, providerEventId: eventId },
        reason: "Authenticated Resend event matched exact staging outbox message and recipient" });
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && (error as { code?: string }).code === "P2002" &&
        await prisma.hrEmailProviderEvent.findUnique({ where: { providerEventId: eventId }, select: { id: true } })) return response(204);
    return response(503);
  }
  return response(204);
}
