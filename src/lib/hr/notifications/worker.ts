import { createQueueDispatcher } from "./dispatch-engine";
import { evaluateRuntimeEmailPolicy, evaluateRecruitmentEmailPolicy, inspectStagingEmailConfiguration } from "../../email-runtime-policy.mjs";
import { prisma } from "../../prisma";
import { resolveEmailSender } from "../../email-senders";
import { stage2CorrectionRequestedEmail, applicationReceivedEmail, stage3ReleaseEmail } from "../../email-templates";
import { queuedRecruitmentTemplates, contextualRecruitmentTemplates, recruitmentScopeField, recruitmentScopeVersion } from "./recruitment-email-scope.mjs";
import { sendHiringEmail } from "../../email";
import { unsealHrCredential } from "../auth/crypto";
import { appendHrAudit } from "../audit";


export function retryAt(attempt: number, now = new Date()) {
  const delayMinutes = Math.min(24 * 60, 2 ** Math.max(0, attempt - 1) * 5);
  return new Date(now.getTime() + delayMinutes * 60_000);
}

export function safeWorkerError(value: unknown) {
  const message = value instanceof Error ? value.message : String(value ?? "Unknown delivery error");
  const secrets = [process.env.RESEND_API_KEY, process.env.EMAIL_WORKER_SECRET].filter((item): item is string => Boolean(item));
  return secrets.reduce((safe, secret) => safe.replaceAll(secret, "[redacted]"), message).replace(/Bearer\s+\S+/gi, "Bearer [redacted]").slice(0, 500);
}

type HrEmailPayload = { credentialEnvelope?: unknown; secureSetupEnvelope?: unknown; handoffEnvelope?: unknown; deliveryMode?: unknown; href?: unknown; recipientName?: unknown; applicationId?: unknown; applicationVersion?: unknown; candidateFirstName?: unknown; positionTitle?: unknown; companyEmail?: unknown; loginUrl?: unknown; instructions?: unknown } | null;
type HrEmailContent = { body: string; html: string };

type NotificationTemplate = {
  title: string;
  body: string;
  ctaLabel: string;
  defaultHref: string;
};

const notificationTemplates: Record<string, NotificationTemplate> = {
  "hr-legacy-onboarding-ready": { title: "HR handover requires review", body: "An approved employment agreement is ready for onboarding review.", ctaLabel: "Review Application", defaultHref: "/hr/recruitment" },
  "hr-recruitment-stage-submitted": { title: "Applicant stage ready for review", body: "A candidate has submitted a recruitment stage. Review the submission in your assigned recruitment workspace.", ctaLabel: "Review Submission", defaultHref: "/hr/recruitment" },
  "hr-application-rejected": { title: "Application update", body: "Thank you for your interest. Your application will not proceed further for this vacancy. You can review your application status through the applicant portal.", ctaLabel: "View Application", defaultHref: "/track" },
  "hr-application-reopened": { title: "Application Reopened – Zentric Analytics", body: "Your application has been returned to the active recruitment process for further consideration. Please visit your candidate portal to review your updated application status and complete any outstanding requirements, where applicable.", ctaLabel: "Review your application", defaultHref: "/track" },
  "application-rejected": { title: "Application update", body: "Sign in to view the decision on your application.", ctaLabel: "View application", defaultHref: "/track" },
  "correction-requested": { title: "Application correction requested", body: "Sign in to read the instructions and submit corrections to the same application.", ctaLabel: "Review instructions", defaultHref: "/track" },
  "hr-application-withdrawn": { title: "Application withdrawn", body: "Your application has been withdrawn. Sign in to view the current record.", ctaLabel: "View application", defaultHref: "/track" },
  "stage-2-unlocked": { title: "Your next application step is ready", body: "Sign in to submit the requested candidate information securely.", ctaLabel: "Continue securely", defaultHref: "/track" },
  "stage-5-agreement-released": { title: "Employment agreement ready", body: "Sign in to review and sign the current employment agreement.", ctaLabel: "Review agreement", defaultHref: "/track" },
  "stage-5-correction-requested": { title: "Employment agreement response needs a correction", body: "Sign in for the correction instructions and the agreement you should review and sign.", ctaLabel: "Review instructions", defaultHref: "/track" },
  "stage-5-rejected": { title: "Employment agreement update", body: "Sign in to view the decision on your signed response.", ctaLabel: "View decision", defaultHref: "/track" },
  "stage-6-unlocked": { title: "Candidate onboarding ready", body: "Sign in to review the current onboarding requests and provide the information securely.", ctaLabel: "Continue securely", defaultHref: "/track" },
  "hr-offer-approval-rejected": { title: "Candidate approval declined", body: "The vacancy approver declined this candidate and offer recommendation. The hiring team must review the internal decision and communicate the applicant's final outcome. This notice is for the hiring team only.", ctaLabel: "Review Internal Decision", defaultHref: "/hr/recruitment" },
  "hr-application-confirmation": { title: "We received your application", body: "Your application has been received and is now in our review queue.", ctaLabel: "Track Application", defaultHref: "/track" },
  "hr-new-application": { title: "New application received", body: "A new candidate application is ready for secure review.", ctaLabel: "Review Application", defaultHref: "/hr/admin/recruitment" },
  "hr-interview-invitation": { title: "Interview invitation", body: "An interview has been scheduled. Review the secure workspace for the confirmed time and details.", ctaLabel: "Review Interview", defaultHref: "/hr/admin/recruitment" },
  "hr-interview-reminder": { title: "Interview reminder", body: "This is a reminder for your upcoming interview. Review the confirmed details in the secure workspace.", ctaLabel: "Review Interview", defaultHref: "/hr/admin/recruitment" },
  "hr-interview-rescheduled": { title: "Interview rescheduled", body: "Your interview schedule has changed. Review the new confirmed time and details.", ctaLabel: "Review New Schedule", defaultHref: "/hr/admin/recruitment" },
  "hr-interview-cancelled": { title: "Interview cancelled", body: "The scheduled interview has been cancelled. Review the secure workspace for any next steps.", ctaLabel: "Review Update", defaultHref: "/hr/admin/recruitment" },
  "hr-assessment-assigned": { title: "Assessment invitation", body: "An assessment is ready for secure review and completion.", ctaLabel: "Review Assessment", defaultHref: "/hr/admin/recruitment" },
  "hr-assessment-cancelled": { title: "Assessment cancelled", body: "Sign in to check your application for current instructions.", ctaLabel: "View application", defaultHref: "/track" },
  "hr-offer-reminder": { title: "Employment offer reminder", body: "Your employment offer is still awaiting your response. Review the exact approved version before its deadline.", ctaLabel: "Review Offer", defaultHref: "/track" },
  "hr-offer-accepted": { title: "Offer acceptance confirmed", body: "Your acceptance of the exact approved employment offer has been recorded.", ctaLabel: "Review Application", defaultHref: "/track" },
  "hr-offer-declined": { title: "Offer decision confirmed", body: "Your decision to decline the employment offer has been recorded.", ctaLabel: "Review Application", defaultHref: "/track" },
  "hr-offer-amendment-issued": { title: "Proposed employment offer amendment", body: "Sign in to review the exact proposal and its response deadline. Your currently accepted terms remain in effect unless you accept the proposal.", ctaLabel: "Review proposal", defaultHref: "/track" },
  "hr-offer-amendment-accepted": { title: "Offer amendment accepted", body: "Your amended terms are recorded. Sign in to see the revised agreement and next steps.", ctaLabel: "See next steps", defaultHref: "/track" },
  "hr-offer-amendment-declined": { title: "Offer amendment declined", body: "Your decision is recorded. Your previously accepted terms remain in effect.", ctaLabel: "Review application", defaultHref: "/track" },
  "hr-document-requested": { title: "Document requested", body: "HR has requested a document. Upload it only through the secure HR workspace.", ctaLabel: "Review Request", defaultHref: "/hr/employee/documents" },
  "hr-document-available": { title: "Document approved", body: "An HR document has passed verification and is available in your secure workspace.", ctaLabel: "View Document", defaultHref: "/hr/employee/documents" },
  "hr-document-rejected": { title: "Document needs attention", body: "An HR document could not be approved. Review the reason and required next step securely.", ctaLabel: "Review Document", defaultHref: "/hr/employee/documents" },
  "hr-document-scan-attention": { title: "Document needs attention", body: "A document upload needs secure review before it can be made available.", ctaLabel: "Review Document", defaultHref: "/hr/employee/documents" },
  "hr-document-scan-result": { title: "Employee document scan completed", body: "A document malware scan completed and is ready for authorized HR review.", ctaLabel: "Review Document", defaultHref: "/hr/admin/documents" },
  "hr-document-expiring": { title: "Document expiration reminder", body: "An HR document is approaching its expiration date. Review it securely and update it if required.", ctaLabel: "Review Document", defaultHref: "/hr/employee/documents" },
  "hr-recruitment-finalized": { title: "Final hiring review complete", body: "Sign in to view your application and the next steps. Account setup and employment activation are separate steps.", ctaLabel: "View application", defaultHref: "/track" },
  "hr-recruitment-final-correction": { title: "Action requested on your application", body: "Sign in to view the instructions from your reviewer.", ctaLabel: "View application", defaultHref: "/track" },
  "hr-recruitment-final-rejected": { title: "An update on your application", body: "Sign in to view the current decision and any instructions from your reviewer.", ctaLabel: "View application", defaultHref: "/track" },
  "hr-employee-activated": { title: "Employee account activated", body: "Your employee record is active and your HR self-service workspace is ready.", ctaLabel: "Open HR Workspace", defaultHref: "/hr/employee" },
  "hr-mfa-enrollment": { title: "MFA enrollment required", body: "Multi-factor authentication is required before you can enter the HR workspace.", ctaLabel: "Complete Security Setup", defaultHref: "/hr/security" },
};

const vacancyTemplate: NotificationTemplate = { title: "Vacancy workflow update", body: "A vacancy has changed state and is ready for secure review.", ctaLabel: "Review Vacancy", defaultHref: "/hr/admin/vacancies" };

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function brandedHrEmail(title: string, body: string, cta?: { label: string; href: string }): HrEmailContent {
  const paragraphs = body.split("\n\n").filter(Boolean);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="margin:0;background:#f8fafc;font-family:Arial,Helvetica,sans-serif;color:#0f172a;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:32px 16px;"><tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#ffffff;border:1px solid #e2e8f0;border-radius:18px;overflow:hidden;"><tr><td style="background:#0f172a;padding:24px 28px;color:#ffffff;font-size:20px;font-weight:700;">Zentric Analytics</td></tr><tr><td style="padding:32px 28px;"><h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;">${escapeHtml(title)}</h1>${paragraphs.map((paragraph) => `<p style="margin:0 0 16px;color:#334155;font-size:16px;line-height:1.6;">${escapeHtml(paragraph)}</p>`).join("")}${cta ? `<p style="margin:24px 0 0;"><a href="${escapeHtml(cta.href)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:999px;padding:12px 18px;font-weight:700;">${escapeHtml(cta.label)}</a></p>` : ""}</td></tr><tr><td style="border-top:1px solid #e2e8f0;padding:18px 28px;color:#64748b;font-size:13px;line-height:1.5;">This message was sent by Zentric Analytics. Do not reply with confidential information.</td></tr></table></td></tr></table></body></html>`;
  return { body: cta ? `${body}\n\n${cta.label}: ${cta.href}` : body, html };
}

function secureHrEmailLink(payload: HrEmailPayload, baseUrl: string) {
  const href = payload?.href;
  if (typeof href !== "string" || !href.startsWith("/") || href.startsWith("//")) {
    throw new Error("HR email payload must contain a safe relative link.");
  }
  if (!/^https:\/\//.test(baseUrl)) throw new Error("APPLICATION_BASE_URL must be HTTPS for HR email delivery.");
  return `${baseUrl}${href}`;
}

export function hrEmailContent(template: string, payload: unknown, applicationBaseUrl = process.env.APPLICATION_BASE_URL ?? ""): HrEmailContent {
  const baseUrl = String(applicationBaseUrl).replace(/\/+$/, "");
  const emailPayload = (payload && typeof payload === "object" ? payload : null) as HrEmailPayload;
  const recipientName = typeof emailPayload?.recipientName === "string" && emailPayload.recipientName.trim()
    ? emailPayload.recipientName.trim()
    : null;
  const greeting = recipientName ? `Hello ${recipientName},\n\n` : "";
  if (template === "hr-mailbox-welcome") {
    const companyEmail = emailPayload?.companyEmail;
    const loginUrl = emailPayload?.loginUrl;
    const secureSetupEnvelope = emailPayload?.secureSetupEnvelope;
    const handoffEnvelope = emailPayload?.handoffEnvelope;
    const deliveryMode = emailPayload?.deliveryMode;
    const instructions = emailPayload?.instructions;
    if (!/^https:\/\//.test(baseUrl) || typeof companyEmail !== "string" || !/^[^\s@]+@zentricanalytics\.com$/i.test(companyEmail) ||
        typeof loginUrl !== "string" || typeof instructions !== "string" || instructions.length > 1000 ||
        /(?:password|passcode|secret|token|verification\s+code)\s*[:=]/i.test(instructions)) throw new Error("Mailbox setup message is invalid.");
    let parsed: URL;
    try { parsed = new URL(loginUrl); } catch { throw new Error("Mailbox login URL is invalid."); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash || /^(localhost|.*\.local)$/i.test(parsed.hostname)) throw new Error("Mailbox login URL is invalid.");
    let setupHref: string;
    let setupText: string;
    if (deliveryMode === "temporary") {
      if (typeof handoffEnvelope !== "string") throw new Error("Mailbox credential handoff is invalid.");
      const handoff = unsealHrCredential(handoffEnvelope);
      if (!/^[A-Za-z0-9_-]{40,}$/.test(handoff)) throw new Error("Mailbox credential handoff is invalid.");
      setupHref = `${baseUrl}/track/mailbox-credential#handoff=${encodeURIComponent(handoff)}`;
      setupText = "A provider-issued temporary credential is available through the protected retrieval link below. Sign in to your candidate portal first using your verified personal email. The link expires after 30 minutes, can be used once, and does not contain the credential in this email. Change the temporary credential immediately at first sign-in.";
    } else {
      if (typeof secureSetupEnvelope !== "string") throw new Error("Mailbox setup link is invalid.");
      let setup: URL;
      try { setup = new URL(unsealHrCredential(secureSetupEnvelope)); } catch { throw new Error("Mailbox setup link is invalid."); }
      if (setup.protocol !== "https:" || setup.username || setup.password || setup.hostname !== parsed.hostname || /^(localhost|.*\.local)$/i.test(setup.hostname)) throw new Error("Mailbox setup URL is invalid.");
      setupHref = setup.toString();
      setupText = "Use the provider-issued secure setup link below to establish mailbox access. Its expiry and use rules are set by the mail provider.";
    }
    const body = `${greeting}Congratulations on completing the recruitment process at Zentric Analytics. Your existing company email account is ready for setup.\n\nCompany email: ${companyEmail}\nCompany email login: ${parsed.toString()}\n\n${setupText}\n\n${instructions}\n\nOnce you have accessed the mailbox, follow the confirmation steps provided by your assigned HR officer. After HR confirms mailbox access, your HRMS invitation can be sent to this company email address.\n\nHuman Resources\nZentric Analytics Limited`;
    return brandedHrEmail("Welcome to Zentric Analytics — Set Up Your Company Email", body, { label: deliveryMode === "temporary" ? "Retrieve temporary mailbox credential" : "Securely set up company email", href: setupHref });
  }
  if (template === "hr-account-invitation") {
    if (!/^https:\/\//.test(baseUrl)) throw new Error("APPLICATION_BASE_URL must be HTTPS for credential email delivery.");
    const credentialEnvelope = emailPayload?.credentialEnvelope;
    if (typeof credentialEnvelope !== "string") throw new Error("Credential email payload is invalid.");
    const token = unsealHrCredential(credentialEnvelope);
    const destination = template === "hr-account-invitation" ? "invitation" : "password-reset";
    const action = destination === "invitation" ? "set up your HR account" : "reset your HR password";
    const href = `${baseUrl}/hr/${destination}/redeem#token=${encodeURIComponent(token)}`;
    return brandedHrEmail(`Zentric HR: ${destination === "invitation" ? "Account setup" : "Password reset"}`, `${greeting}Use the secure one-time link below to ${action}.\n\nThis link is time-limited and single-use. Do not forward it.`, { label: destination === "invitation" ? "Set Up Account" : "Reset Password", href });
  }

  if (template === "hr-offer-issued") {
    const href = secureHrEmailLink(emailPayload, baseUrl);
    return brandedHrEmail("Your employment offer is ready", `${greeting}Your employment offer is ready for review.\n\nReview the exact approved offer and accept or decline it securely.`, { label: "Review & Accept Offer", href });
  }

  if (template === "hr-application-reopened") {
    const firstName = typeof emailPayload?.candidateFirstName === "string" ? emailPayload.candidateFirstName.trim().slice(0, 100) : "Candidate";
    const positionTitle = typeof emailPayload?.positionTitle === "string" ? emailPayload.positionTitle.trim().slice(0, 160) : "the advertised position";
    const href = secureHrEmailLink(emailPayload, baseUrl);
    const body = `Dear ${firstName},\n\nFollowing a further review of your application, we are pleased to inform you that your application for the position of ${positionTitle} at Zentric Analytics has been reconsidered and reopened.\n\nYour application has been returned to the active recruitment process for further consideration.\n\nPlease visit your candidate portal to review your updated application status and complete any outstanding requirements, where applicable.\n\nWe appreciate your patience and continued interest in joining Zentric Analytics.\n\nKind regards,\n\nHuman Resources Team\nZentric Analytics LTD`;
    return brandedHrEmail("Application Reopened – Zentric Analytics", body, { label: "Review your application", href });
  }

  if (template === "hr-handover-created") {
    const href = secureHrEmailLink(emailPayload, baseUrl);
    return brandedHrEmail("HR handover requires review", `${greeting}A candidate has accepted an employment offer and requires HR review.`, { label: "Review HR Handover", href });
  }

  if (template === "hr-password-reset") {
    const credentialEnvelope = emailPayload?.credentialEnvelope;
    if (typeof credentialEnvelope !== "string") throw new Error("Password reset code payload is invalid.");
    const token = unsealHrCredential(credentialEnvelope);
    // Expire legacy queued OTP messages safely during the link-only rollout.
    // Never send a code that the current recovery UI cannot redeem.
    if (/^\d{6}$/.test(token)) return brandedHrEmail("Request a new Zentric HRMS reset link", `${greeting}This is an older password recovery request. The verification-code recovery flow has been replaced with secure single-use reset links. Please request a new link from the HRMS sign-in page.`, { label: "Request a reset link", href: `${baseUrl}/hr/password-reset` });
    if (!/^[A-Za-z0-9_-]{40,}$/.test(token)) throw new Error("Password reset link payload is invalid.");
    return brandedHrEmail("Reset your Zentric HRMS password", `${greeting}A password reset was requested for your Zentric Analytics HRMS account. Use the secure link below to choose a new password. The link expires in 30 minutes and can be used once. If you did not request this reset, ignore this email.`, { label: "Reset Password", href: `${baseUrl}/hr/password-reset/redeem#token=${encodeURIComponent(token)}` });
  }

  if (template === "hr-password-reset-complete") {
    const href = secureHrEmailLink({ href: "/hr/login" }, baseUrl);
    return brandedHrEmail("Your Zentric HR password was changed", `${greeting}Your HR password was successfully changed and all existing HR sessions were signed out.\n\nIf you did not make this change, contact Zentric Analytics HR or Security immediately.`, { label: "Sign In to Zentric HR", href });
  }
  if (template === "stage-2-correction-requested") {
    return stage2CorrectionRequestedEmail(secureHrEmailLink({ href: "/track" }, baseUrl));
  }
  if (template === "stage-2-approved-stage-3-available" || template === "stage-3-instructions-available") {
    return stage3ReleaseEmail(template, secureHrEmailLink({ href: "/track" }, baseUrl));
  }
  if (template === "application-received") {
    const reference = (payload as { applicationReference?: unknown } | null)?.applicationReference;
    if (typeof reference !== "string" || !reference) throw new Error("Missing application reference.");
    return applicationReceivedEmail({ applicationId: reference, candidateName: recipientName ?? undefined });
  }
  const definition = notificationTemplates[template] ?? (template.startsWith("hr-vacancy-") ? vacancyTemplate : null);
  if (!definition) throw new Error(`Unknown HR email template: ${template}`);
  const href = secureHrEmailLink({ href: typeof emailPayload?.href === "string" ? emailPayload.href : definition.defaultHref }, baseUrl);
  return brandedHrEmail(definition.title, `${greeting}${definition.body}`, { label: definition.ctaLabel, href });
}

export function hrEmailBody(template: string, payload: unknown, applicationBaseUrl = process.env.APPLICATION_BASE_URL ?? "") {
  return hrEmailContent(template, payload, applicationBaseUrl).body;
}

const dispatcher = createQueueDispatcher({
  client: prisma,
  policy: (recipient, recruitment) => (recruitment ? evaluateRecruitmentEmailPolicy : evaluateRuntimeEmailPolicy)(process.env, recipient),
  queueScope: () => process.env.STAGING_RECRUITMENT_EMAIL_ENABLED === "true" &&
    inspectStagingEmailConfiguration(process.env).mode === "recruitment-only"
    ? { template: { in: [...queuedRecruitmentTemplates, ...contextualRecruitmentTemplates] }, payload: { path: [recruitmentScopeField], equals: recruitmentScopeVersion } }
    : {},
  providerConfigured: () => process.env.EMAIL_PROVIDER === "resend" && Boolean(process.env.RESEND_API_KEY),
  render: (template, payload) => {
    resolveEmailSender(template);
    return hrEmailContent(template, payload);
  },
  send: sendHiringEmail,
});

export async function processHrOutbox(limit = 25, now = new Date()) {
  // Leases/final authorization always use a fresh server clock, not batch time.
  void now;
  await scrubExpiredMailboxHandoffs();
  await markDeliveryUnconfirmed();
  return dispatcher.processBatch(limit);
}

async function scrubExpiredMailboxHandoffs(now = new Date()) {
  await prisma.hrMailboxCredentialHandoff.updateMany({ where: { expiresAt: { lte: now }, consumedAt: null, revokedAt: null, credentialEnvelope: { not: null } },
    data: { credentialEnvelope: null, revokedAt: now } });
}

const DELIVERY_CONFIRMATION_WINDOW_MS = 24 * 60 * 60 * 1000;
async function markDeliveryUnconfirmed() {
  const cutoff = new Date(Date.now() - DELIVERY_CONFIRMATION_WINDOW_MS);
  const pending = await prisma.hrEmailOutbox.findMany({ where: { status: "PROVIDER_ACCEPTED", providerAcceptedAt: { lte: cutoff } },
    select: { id: true, organizationId: true, providerAcceptedAt: true }, take: 100, orderBy: { providerAcceptedAt: "asc" } });
  for (const row of pending) await prisma.$transaction(async tx => {
    const changed = await tx.hrEmailOutbox.updateMany({ where: { id: row.id, organizationId: row.organizationId,
      status: "PROVIDER_ACCEPTED", providerAcceptedAt: { lte: cutoff }, deliveredAt: null }, data: { status: "DELIVERY_UNCONFIRMED", version: { increment: 1 } } });
    if (changed.count !== 1) return;
    await appendHrAudit(tx, { organizationId: row.organizationId, actorRole: "EMAIL_WORKER", entityType: "HrEmailOutbox", entityId: row.id,
      action: "hr.email.delivery_confirmation_timeout", previousValues: { status: "PROVIDER_ACCEPTED", providerAcceptedAt: row.providerAcceptedAt },
      newValues: { status: "DELIVERY_UNCONFIRMED" }, reason: "No authenticated recipient-server delivery event arrived within 24 hours" });
  });
}

export async function processHrOutboxItem(outboxId: string, now = new Date(), organizationId?: string) {
  void now;
  return dispatcher.processItem(outboxId, organizationId);
}
