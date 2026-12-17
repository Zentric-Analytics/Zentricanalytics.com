import crypto from 'node:crypto';
import { prisma } from './prisma';
import { maskEmail, maskGeneric } from './security';
import { resolveEmailSender } from './email-senders';
import { evaluateRuntimeEmailPolicy, evaluateRecruitmentEmailPolicy, evaluateCandidateEmailOtpPolicy, type RuntimeEmailPolicy } from './email-runtime-policy.mjs';

import { directRecruitmentTemplates } from "./hr/notifications/recruitment-email-scope.mjs";

export type EmailEvent = {
  to: string;
  subject: string;
  applicationId: string;
  portalUrl?: string;
  template: string;
  body?: string;
  html?: string;
  replyTo?: string;
  sensitiveBody?: boolean;
  dispatchKey?: string;
};

export type EmailSendResult = {
  provider: 'console' | 'resend';
  status: 'sent' | 'failed' | 'held' | 'configuration_blocked' | 'uncertain' | 'simulated';
  invoked?: boolean;
  retryable?: boolean;
  providerMessageId?: string;
  failureReason?: string;
};

const RESEND_EMAIL_URL = 'https://api.resend.com/emails';
function selectedProvider() {
  return process.env.EMAIL_PROVIDER === 'resend' ? 'resend' : 'console';
}

function textToHtml(text: string) {
  return `<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br />')}</p>`;
}

async function sendConsoleEmail(event: EmailEvent): Promise<EmailSendResult> {
  const sender = resolveEmailSender(event.template);
  console.info('Hiring email delivery', {
    provider: 'console',
    status: 'simulated',
    to: maskEmail(event.to),
    subject: event.subject,
    applicationId: maskGeneric(event.applicationId),
    template: event.template,
    senderCategory: sender.category,
  });
  return { provider: 'console', status: 'simulated', invoked: false };
}

async function sendResendEmail(event: EmailEvent): Promise<EmailSendResult> {
  const sender = resolveEmailSender(event.template);
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return { provider: 'resend', status: 'configuration_blocked', invoked: false, failureReason: 'EMAIL_PROVIDER_CONFIGURATION_REQUIRED' };

  try {
    const response = await fetch(RESEND_EMAIL_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...(event.dispatchKey ? { 'Idempotency-Key': event.dispatchKey } : {}) },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        from: sender.from,
        reply_to: event.replyTo ?? sender.replyTo,
        to: [event.to],
        subject: event.subject,
        text: event.body ?? '',
        html: event.html ?? (event.body ? textToHtml(event.body) : undefined),
      }),
    });
    const payload = await response.json().catch(() => ({})) as { id?: string; message?: string; name?: string; error?: string };
    if (!response.ok) {
      return { provider: 'resend', status: response.status >= 500 || response.status === 408 ? 'uncertain' : 'failed', invoked: true, retryable: response.status === 429, failureReason: 'EMAIL_PROVIDER_RESPONSE_' + response.status };
    }
    if (typeof payload.id !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(payload.id)) return { provider: 'resend', status: 'uncertain', invoked: true, failureReason: 'EMAIL_PROVIDER_ACCEPTANCE_UNCONFIRMED' };
    return { provider: 'resend', status: 'sent', providerMessageId: payload.id, invoked: true };
  } catch {
    return { provider: 'resend', status: 'uncertain', invoked: true, failureReason: 'EMAIL_PROVIDER_OUTCOME_UNCERTAIN' };
  }
}

async function deliverHiringEmail(event: EmailEvent, policy: RuntimeEmailPolicy): Promise<EmailSendResult> {
  if (policy.decision === 'SIMULATED') return sendConsoleEmail(event);
  if (policy.decision !== 'ALLOW') return { provider: selectedProvider(), status: policy.decision === 'HOLD' || policy.decision === 'INVALID_RECIPIENT' ? 'held' : 'configuration_blocked', invoked: false, failureReason: policy.reasonCode };
  if (event.replyTo && !/^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(event.replyTo)) throw new Error('Invalid reply-to address.');
  if (event.dispatchKey && !/^[A-Za-z0-9_-]{1,128}$/.test(event.dispatchKey)) return { provider: selectedProvider(), status: 'configuration_blocked', invoked: false, failureReason: 'INVALID_DISPATCH_KEY' };
  if (event.sensitiveBody && selectedProvider() !== 'resend') return { provider: 'console', status: 'failed', failureReason: 'Sensitive mailbox messages require a real email provider.' };
  return selectedProvider() === 'resend' ? sendResendEmail(event) : sendConsoleEmail(event);
}

/** Recruitment scope is assigned by trusted server adapters, never by a request. */
export async function sendHiringEmail(event: EmailEvent, recruitment = false): Promise<EmailSendResult> {
  const policy = recruitment ? evaluateRecruitmentEmailPolicy : evaluateRuntimeEmailPolicy;
  return deliverHiringEmail(event, policy(process.env, event.to));
}

/** Dedicated server-only transport for a fresh Stage 1 candidate OTP.
 * The caller must first establish consent, active vacancy, current owner-approved
 * intake policy and rate limits. No arbitrary subject, body, template or queue
 * event can use the candidate-specific recipient rule. */
export async function sendCandidateEmailVerificationCode(to: string, code: string, nonce: string): Promise<EmailSendResult> {
  if (!/^\d{6}$/.test(code) || !/^[0-9a-f]{64}$/.test(nonce)) {
    return { provider: selectedProvider(), status: 'configuration_blocked', invoked: false, failureReason: 'INVALID_CANDIDATE_OTP' };
  }
  const policy = evaluateCandidateEmailOtpPolicy(process.env, to);
  return deliverHiringEmail({ to, subject: 'Verify your Zentric Careers email',
    applicationId: nonce, template: 'access-code', sensitiveBody: true, dispatchKey: nonce,
    body: 'Your Zentric Careers verification code is ' + code + '. It expires in 10 minutes. Do not share it. If you did not request this, ignore this email.' }, policy);
}

/** A one-time, OTP-backed recovery message for a finalized employee's existing
 * recruitment application. The caller enforces lifecycle authority and rate
 * limits; recipient policy is still the same candidate OTP policy. */
export async function sendEmployeePersonalEmailVerification(to: string, code: string, verificationUrl: string, dispatchKey: string): Promise<EmailSendResult> {
  if (!/^\d{6}$/.test(code) || !/^[a-f0-9]{64}$/.test(dispatchKey)) {
    return { provider: selectedProvider(), status: 'configuration_blocked', invoked: false, failureReason: 'INVALID_EMPLOYEE_EMAIL_OTP' };
  }
  let url: URL;
  let configuredOrigin: string;
  try { url = new URL(verificationUrl); configuredOrigin = new URL(process.env.APPLICATION_BASE_URL ?? '').origin; } catch {
    return { provider: selectedProvider(), status: 'configuration_blocked', invoked: false, failureReason: 'INVALID_VERIFICATION_URL' };
  }
  if (url.protocol !== 'https:' || url.origin !== configuredOrigin) {
    return { provider: selectedProvider(), status: 'configuration_blocked', invoked: false, failureReason: 'UNTRUSTED_VERIFICATION_URL' };
  }
  return deliverHiringEmail({ to, subject: 'Verify your email for Zentric Analytics onboarding',
    applicationId: dispatchKey, template: 'access-code', sensitiveBody: true, dispatchKey,
    body: `A Zentric Analytics HR administrator requested email ownership verification for employee onboarding. Open ${url.toString()} and enter code ${code}. The code expires in 10 minutes. If you did not expect this, ignore this email.`,
  }, evaluateCandidateEmailOtpPolicy(process.env, to));
}

export async function sendAndRecordEmail(event: EmailEvent) {
  // Commit intent before HTTP. A crash after this point is uncertain and must
  // never be interpreted as permission to retry a possibly accepted message.
  const id = crypto.randomUUID();
  const pending = await prisma.$transaction(async tx => {
    const record = await tx.emailNotification.create({ data: {
      id, applicationId: event.applicationId, toEmail: event.to,
      template: event.template, subject: event.subject, status: 'dispatching',
    } });
    await tx.auditLog.create({ data: { applicationId: event.applicationId,
      actorType: 'system', action: 'Email dispatch intent recorded',
      metadata: { notificationId: id, template: event.template, status: 'dispatching' },
    } });
    return record;
  });
  let result: EmailSendResult;
  try { result = await sendHiringEmail({ ...event, dispatchKey: event.dispatchKey ?? id }, directRecruitmentTemplates.has(event.template)); }
  catch { result = { provider: selectedProvider(), status: 'uncertain', failureReason: 'EMAIL_DISPATCH_OUTCOME_UNCERTAIN' }; }
  console.info('Hiring email delivery status', {
    provider: result.provider,
    status: result.status,
    to: maskEmail(event.to),
    applicationId: maskGeneric(event.applicationId),
    template: event.template,
    providerMessageId: result.providerMessageId,
    failureReason: result.failureReason,
  });
  try { return await prisma.$transaction(async tx => {
    const record = await tx.emailNotification.update({
    where: { id }, data: {
      status: result.status,
      providerMessageId: result.providerMessageId,
      failureReason: result.failureReason,
    },
  });
  await tx.auditLog.create({
    data: {
      applicationId: event.applicationId,
      actorType: 'system',
      action: 'Email dispatch outcome recorded',
      metadata: { notificationId: id, template: event.template, status: result.status, provider: result.provider, providerMessageId: result.providerMessageId, failureReason: result.failureReason },
    },
  });
    return record;
  }); } catch {
    // Intent remains durable. Do not throw a post-send persistence error back
    // into an application submission and encourage a duplicate user retry.
    console.error('Email outcome persistence requires reconciliation', { notificationId: id });
    return { ...pending, status: 'uncertain', providerMessageId: undefined, failureReason: 'EMAIL_OUTCOME_PERSISTENCE_UNCERTAIN' };
  }
}
