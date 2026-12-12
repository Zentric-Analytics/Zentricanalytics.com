import { normalizedEmail } from "../src/lib/environment-policy-rules.mjs";
import { evaluateRecruitmentEmailPolicy } from "../src/lib/email-runtime-policy.mjs";
import { recruitmentScopeField, recruitmentScopeVersion } from "../src/lib/hr/notifications/recruitment-email-scope.mjs";
import { assertSharedStagingDatabase } from "./hr-staging-legacy-counter-fence.mjs";

const failureReason = "INVALID_STAGING_RECIPIENT_ALLOWLIST";
const receiptTemplate = "application-received";

export async function recoverStagingApplicationReceipts(db, env, report, now = new Date()) {
  await assertSharedStagingDatabase(db, env);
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
