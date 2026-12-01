'use server';

import { z } from 'zod';
import { headers } from 'next/headers';
import { prisma } from '@/lib/prisma';
import { checkRateLimit } from '@/lib/rate-limit';
import { contactInput, deliverContactEnquiry } from '@/lib/contact-enquiry';
import { sealContactPayload } from '@/lib/contact-crypto';
import { contactDeliveryDestination } from '@/lib/contact-policy';
import { nextActiveContactReview } from '@/lib/contact-retention';
import { sendHiringEmail } from '@/lib/email';

const contactSchema = contactInput;

export type ContactFormState = {
  status: 'idle' | 'success' | 'error';
  message: string;
  recovery?: 'same-intent' | 'new-intent' | 'reconcile';
  requestId?: string;
  fieldErrors?: Partial<Record<keyof z.infer<typeof contactSchema>, string>>;
};

export async function submitContactEnquiry(_previousState: ContactFormState, formData: FormData): Promise<ContactFormState> {
  const parsed = contactSchema.safeParse({
    fullName: formData.get('fullName'),
    workEmail: formData.get('workEmail'),
    phoneNumber: formData.get('phoneNumber'),
    organization: formData.get('organization'),
    serviceNeed: formData.get('serviceNeed') ?? '',
    projectBudget: formData.get('projectBudget') ?? '',
    message: formData.get('message'),
  });

  if (!parsed.success) {
    return {
      status: 'error',
      message: 'Please review the highlighted fields and try again.',
      fieldErrors: Object.fromEntries(
        Object.entries(parsed.error.flatten().fieldErrors).map(([field, errors]) => [field, errors?.[0] ?? 'This field needs attention.']),
      ),
    };
  }

  const failure: ContactFormState = { status: 'error', message: 'Delivery is unconfirmed. Do not send this enquiry again while its outcome is unknown. Please contact us directly if you need assistance.', recovery: 'reconcile' };
  const id = z.string().uuid().safeParse(formData.get('requestId'));
  if (!id.success || formData.get('website')) return failure;
  failure.requestId = id.data;
  // ODR-001 approves routing only. Explicit activation, schema rollout and
  // provider acceptance remain separate; simulation is never delivery success.
  const destination = contactDeliveryDestination(process.env);
  if (!destination) return { status: 'error', message: 'Enquiry delivery is currently unavailable. Your draft has been preserved; please contact us directly.', recovery: 'same-intent', requestId: id.data };
  try {
    const h = await headers();
    const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
    const limits = await Promise.all([
      checkRateLimit({ scope: 'contact-ip', key: ip, limit: 5, windowMs: 15 * 60_000 }),
      checkRateLimit({ scope: 'contact-email', key: parsed.data.workEmail, limit: 5, windowMs: 60 * 60_000 }),
    ]);
    if (limits.some(limit => !limit.allowed)) return { status: 'error', message: 'Please wait before submitting another enquiry.', recovery: 'same-intent', requestId: id.data };
    const organization = await prisma.hrOrganization.findUnique({ where: { slug: process.env.CONTACT_ORGANIZATION_SLUG || 'zentric-analytics' }, select: { id: true } });
    if (!organization) return { status: 'error', message: 'Enquiry delivery is currently unavailable. Your draft has been preserved.', recovery: 'same-intent', requestId: id.data };
    const status = await deliverContactEnquiry({ store: {
      create: data => {
        const now = new Date();
        return prisma.contactEnquiry.create({ data: { ...data, organizationId: organization.id, lifecycleState: 'ACTIVE', lastHandledAt: now, reviewedAt: now, nextReviewAt: nextActiveContactReview(now), legalHold: false, investigation: false } });
      },
      findUnique: input => prisma.contactEnquiry.findUnique(input),
      update: input => prisma.contactEnquiry.update(input),
    }, seal: sealContactPayload, send: sendHiringEmail }, id.data, parsed.data, destination);
    if (status === 'ACCEPTED') return { status: 'success', message: 'Your enquiry was accepted for delivery. Thank you for contacting us.', requestId: id.data };
    if (status === 'FAILED' || status === 'HELD') return { status: 'error', message: 'This attempt was not accepted for delivery. Your draft is preserved. You can explicitly start a new attempt, or contact us directly.', recovery: 'new-intent', requestId: id.data };
    return failure;
  } catch {
    console.error('Contact enquiry processing failed');
    return failure;
  }
}
