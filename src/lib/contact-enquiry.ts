import crypto from 'node:crypto';
import { z } from 'zod';
import type { EmailEvent, EmailSendResult } from './email';

export const contactInput = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name.').max(160),
  workEmail: z.string().trim().email('Enter a valid work email.').max(180).transform(value => value.toLowerCase()),
  phoneNumber: z.string().trim().max(60).optional(),
  organization: z.string().trim().max(160).optional(),
  serviceNeed: z.string().trim().min(1, 'Select what we can help you with.').max(100),
  projectBudget: z.string().trim().min(1, 'Select a project budget.').max(100),
  message: z.string().trim().min(10, 'Tell us a little more about your enquiry.').max(10000),
});
type ContactInput = z.infer<typeof contactInput>;
type Receipt = { id: string; contentHash: string; status: string };
type Store = {
  create(data: { id: string; contentHash: string; payloadEncrypted: string; recipient: string; status: string }): Promise<Receipt>;
  findUnique(input: { where: { id: string } }): Promise<Receipt | null>;
  update(input: { where: { id: string }; data: { status: string; providerMessageId?: string; failureReason?: string } }): Promise<Receipt>;
};

/** One request ID admits at most one invocation. Uncertain intent is never replayed. */
export async function deliverContactEnquiry(deps: { store: Store; seal: (text: string) => string; send: (event: EmailEvent) => Promise<EmailSendResult> }, id: string, input: ContactInput, destination: string) {
  z.string().uuid().parse(id);
  const data = contactInput.parse(input);
  const recipient = z.string().email().max(180).parse(destination.trim());
  const serialized = JSON.stringify(data);
  const contentHash = crypto.createHash('sha256').update(serialized).digest('hex');
  try {
    await deps.store.create({ id, contentHash, payloadEncrypted: deps.seal(serialized), recipient, status: 'DISPATCHING' });
  } catch (error) {
    if ((error as { code?: string })?.code !== 'P2002') throw error;
    const existing = await deps.store.findUnique({ where: { id } });
    if (!existing || existing.contentHash !== contentHash) throw new Error('CONTACT_REQUEST_CONFLICT');
    return existing.status;
  }
  let result: EmailSendResult;
  try {
    result = await deps.send({ applicationId: id, to: recipient, replyTo: data.workEmail,
      template: 'contact-enquiry', subject: 'Website project enquiry', sensitiveBody: true, dispatchKey: id,
      body: Object.entries(data).map(([key, value]) => `${key}: ${value ?? ''}`).join('\n'),
    });
  } catch { result = { provider: 'resend', status: 'uncertain', failureReason: 'CONTACT_DELIVERY_UNCERTAIN' }; }
  const status = result.status === 'sent' && result.invoked === true && result.providerMessageId ? 'ACCEPTED'
    : result.status === 'held' ? 'HELD' : result.status === 'uncertain' ? 'UNCERTAIN' : 'FAILED';
  try {
    await deps.store.update({ where: { id }, data: { status, providerMessageId: result.providerMessageId, failureReason: result.failureReason } });
    return status;
  } catch { return 'UNCERTAIN'; }
}
