'use server';
import { handleContactEnquiry, requestContactDecision, approveContactDecision, reviewContactRetentionPolicy, approveContactRetentionPolicy, eraseContactPayload } from '@/lib/contact-governance';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

// Every service re-authenticates the current session, tenant, MFA and explicit
// capability inside its transaction. No role or capability is granted here.
export async function handleContactAction(input: Parameters<typeof handleContactEnquiry>[0]) { return handleContactEnquiry(input); }
export async function requestContactDecisionAction(input: Parameters<typeof requestContactDecision>[0]) { return requestContactDecision(input); }
export async function approveContactDecisionAction(id: string, phase: 'LEGAL' | 'INDEPENDENT') { return approveContactDecision(id, phase); }
export async function reviewContactRetentionPolicyAction(input: Parameters<typeof reviewContactRetentionPolicy>[0]) { return reviewContactRetentionPolicy(input); }
export async function approveContactRetentionPolicyAction(reviewId: string) { return approveContactRetentionPolicy(reviewId); }
export async function eraseContactPayloadAction(input: Parameters<typeof eraseContactPayload>[0]) { return eraseContactPayload(input); }
export async function handleContactReviewFormAction(action: 'CLOSE' | 'REOPEN' | 'REVIEW', form: FormData) {
  await handleContactEnquiry({ id: z.string().uuid().parse(form.get('id')), expectedVersion: z.coerce.number().int().nonnegative().parse(form.get('version')), action: z.enum(['CLOSE', 'REOPEN', 'REVIEW']).parse(action), reasonRef: z.string().parse(form.get('reasonRef')), purposeCompleted: form.get('purposeCompleted') === 'on' });
  revalidatePath('/hr/contact');
}
