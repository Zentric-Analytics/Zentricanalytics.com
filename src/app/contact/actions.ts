'use server';

import { z } from 'zod';
import { headers } from 'next/headers';
import { prisma } from '@/lib/prisma';
import { checkRateLimit } from '@/lib/rate-limit';
import { contactInput, deliverContactEnquiry } from '@/lib/contact-enquiry';
import { sealHrCredential } from '@/lib/hr/auth/crypto';
import { sendHiringEmail } from '@/lib/email';

const contactSchema = contactInput;

export type ContactFormState = {
  status: 'idle' | 'success' | 'error';
  message: string;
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

  const failure: ContactFormState = { status: 'error', message: 'We could not confirm delivery of your enquiry. Please contact us directly if you need assistance.' };
  const id = z.string().uuid().safeParse(formData.get('requestId'));
  if (!id.success || formData.get('website')) return failure;
  // No invented company destination. Configuration and schema rollout must be
  // separately approved; simulation is never reported as successful delivery.
  const destination = process.env.CONTACT_ENQUIRY_TO;
  if (!destination) return failure;
  try {
    const h = await headers();
    const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
    const limits = await Promise.all([
      checkRateLimit({ scope: 'contact-ip', key: ip, limit: 5, windowMs: 15 * 60_000 }),
      checkRateLimit({ scope: 'contact-email', key: parsed.data.workEmail, limit: 5, windowMs: 60 * 60_000 }),
    ]);
    if (limits.some(limit => !limit.allowed)) return { status: 'error', message: 'Please wait before submitting another enquiry.' };
    const status = await deliverContactEnquiry({ store: {
      create: data => prisma.contactEnquiry.create({ data }),
      findUnique: input => prisma.contactEnquiry.findUnique(input),
      update: input => prisma.contactEnquiry.update(input),
    }, seal: sealHrCredential, send: sendHiringEmail }, id.data, parsed.data, destination);
    return status === 'ACCEPTED' ? { status: 'success', message: 'Your enquiry was accepted for delivery. Thank you for contacting us.' } : failure;
  } catch {
    console.error('Contact enquiry processing failed');
    return failure;
  }
}
