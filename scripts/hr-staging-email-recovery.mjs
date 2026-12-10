import { evaluateRecruitmentEmailPolicy } from "../src/lib/email-runtime-policy.mjs";
import { normalizedEmail } from "../src/lib/environment-policy-rules.mjs";
import { queuedRecruitmentTemplates, recruitmentScopeField, recruitmentScopeVersion } from "../src/lib/hr/notifications/recruitment-email-scope.mjs";
import { assertSharedStagingDatabase } from "./hr-staging-legacy-counter-fence.mjs";
import { readStagingReleasePhase } from "./hr-staging-maintenance.mjs";

const failureReason = "INVALID_STAGING_RECIPIENT_ALLOWLIST";
const receiptTemplate = "application-received";

function allowlistState(raw) {
  if (raw === undefined) return "missing";
  try {
    const values = JSON.parse(raw);
    if (!Array.isArray(values)) return "not-an-array";
    if (!values.length) return "empty-array";
    return values.every(normalizedEmail) ? "valid-nonempty-array" : "invalid-entry";
  } catch {
    return "invalid-json";
  }
}

function assertStagingOperation(env, phase) {
  if (readStagingReleasePhase(env) !== phase || env.HR_RELEASE_EXECUTION_CONFIRM !== "apply-approved-release" ||
      env.MIGRATION_DATABASE_URL) throw new Error("Release email operations require the approved staging deployment.");
}

export async function inspectStagingEmailIncident(db, env, report) {
  assertStagingOperation(env, "maintenance");
  await assertSharedStagingDatabase(db, { ...env, HR_STAGING_RELEASE_PHASE: "shared-default" });
  const [direct, outbox, expired] = await db.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    return Promise.all([
      tx.emailNotification.groupBy({
        by: ["template", "status", "failureReason"], _count: { _all: true, providerMessageId: true },
      }),
      tx.hrEmailOutbox.groupBy({
        by: ["template", "status", "holdReason", "dispatchPhase", "safetyContractVersion", "attemptCount"],
        _count: { _all: true, providerMessageId: true, providerAcceptedAt: true },
      }),
      tx.hrEmailOutbox.count({
        where: { status: { in: ["PENDING", "FAILED", "HELD"] }, messageExpiresAt: { lte: new Date() } },
      }),
    ]);
  });
  // Limit emitted fields to governed values and counts. No recipient, message body,
  // provider credential, payload, or provider response is included.
  const directSummary = {};
  let directProviderIds = 0;
  for (const row of direct) {
    const state = ["sent", "failed", "held", "dispatching", "uncertain", "simulated", "configuration_blocked"].includes(row.status)
      ? row.status : "other";
    const kind = row.template === receiptTemplate ? "receipt" : row.template === "access-code" ? "access-code" : "other";
    const key = [kind, state, row.failureReason === failureReason ? "allowlist" : ""].filter(Boolean).join("/");
    directProviderIds += row._count.providerMessageId;
    directSummary[key] = (directSummary[key] ?? 0) + row._count._all;
  }
  const queueSummary = {};
  let queueProviderIds = 0;
  let queueProviderAcceptances = 0;
  for (const row of outbox) {
    const kind = queuedRecruitmentTemplates.includes(row.template) ? "recruitment" : "other";
    queueProviderIds += row._count.providerMessageId;
    queueProviderAcceptances += row._count.providerAcceptedAt;
    const key = [kind, row.status, row.holdReason ?? row.dispatchPhase ?? "legacy",
      row.safetyContractVersion === 1 ? "v1" : "legacy", row.attemptCount === 0 ? "zero-attempts" : "attempted"].join("/");
    queueSummary[key] = (queueSummary[key] ?? 0) + row._count._all;
  }
  report("Staging email incident inventory " + JSON.stringify({
    allowlist: allowlistState(env.STAGING_EMAIL_RECIPIENT_ALLOWLIST),
    resendConfigured: env.EMAIL_PROVIDER === "resend" && Boolean(env.RESEND_API_KEY?.trim()),
    direct: directSummary, directProviderIds, outbox: queueSummary, queueProviderIds, queueProviderAcceptances, expired,
  }));
}

export async function recoverStagingApplicationReceipts(db, env, report, now = new Date()) {
  assertStagingOperation(env, "shared-default");
  const since = new Date(env.HR_STAGING_RECEIPT_RECOVERY_SINCE);
  const age = now.getTime() - since.getTime();
  if (!Number.isFinite(age) || age <= 0 || age > 48 * 60 * 60_000 ||
      evaluateRecruitmentEmailPolicy(env, "probe@example.com").decision !== "ALLOW" ||
      env.STAGING_RECRUITMENT_EMAIL_ENABLED !== "true") {
    throw new Error("Release receipt recovery requires a recent approved incident window and configured recruitment delivery.");
  }
  const blockedReceipt = {
    template: receiptTemplate, status: "configuration_blocked", failureReason, providerMessageId: null,
  };
  const candidates = await db.jobApplication.findMany({
    where: {
      hrOrganization: { slug: "zentric-analytics" },
      deletedAt: null, privacyConsent: true, currentStageOrder: 1, recruitmentStatus: "PENDING_REVIEW",
      submissionKey: { not: null }, vacancyId: { not: null },
      emails: { some: { ...blockedReceipt, createdAt: { gte: since, lte: now } } },
    },
    select: { id: true }, take: 101,
  });
  if (candidates.length > 100) throw new Error("Release receipt recovery exceeds the incident review limit.");
  let queued = 0;
  for (const { id } of candidates) {
    queued += await db.$transaction(async tx => {
      const app = await tx.jobApplication.findUnique({
        where: { id }, include: { applicant: true, emails: { where: { template: { in: [receiptTemplate, "hr-application-confirmation"] } } } },
      });
      if (!app?.organizationId || app.deletedAt || !app.privacyConsent || app.currentStageOrder !== 1 ||
          app.recruitmentStatus !== "PENDING_REVIEW" || app.emails.length !== 1) return 0;
      const [original] = app.emails;
      const recipient = normalizedEmail(app.applicant.email);
      if (!recipient || recipient !== normalizedEmail(original.toEmail) || original.status !== blockedReceipt.status ||
          original.template !== receiptTemplate || original.failureReason !== failureReason || original.providerMessageId ||
          original.createdAt < since || original.createdAt > now ||
          evaluateRecruitmentEmailPolicy(env, recipient).decision !== "ALLOW") return 0;
      const idempotencyKey = "recover-application-receipt:" + id;
      const inserted = await tx.hrEmailOutbox.createMany({
        skipDuplicates: true,
        data: {
          organizationId: app.organizationId, recipient, template: receiptTemplate,
          subject: original.subject, idempotencyKey, safetyContractVersion: 1, dispatchPhase: "NONE",
          payload: { applicationReference: app.applicationReference ?? app.applicationId, [recruitmentScopeField]: recruitmentScopeVersion, recoveryApplicationId: id },
          messageExpiresAt: new Date(original.createdAt.getTime() + 48 * 60 * 60_000),
        },
      });
      if (inserted.count) await tx.auditLog.create({ data: {
        applicationId: id, actorType: "system", action: "Email receipt recovery queued",
        metadata: { notificationId: original.id, idempotencyKey, reasonCode: failureReason },
      } });
      return inserted.count;
    }, { isolationLevel: "Serializable" });
  }
  report("Staging email receipt recovery " + JSON.stringify({ candidates: candidates.length, queued }));
}
