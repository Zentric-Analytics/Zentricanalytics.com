/** ODR-001 approves addresses; activation and real sends require separate approval. */
export const APPROVED_CONTACT_ROUTING = Object.freeze({ to: 'support@zentricanalytics.com', from: 'noreply@zentricanalytics.com', replyTo: 'VALIDATED_VISITOR_EMAIL' });

export function contactDeliveryDestination(env: Record<string, string | undefined>) {
  if (env.CONTACT_ENQUIRY_DELIVERY_ENABLED !== 'true') return null;
  const matches = (value: string | undefined, approved: string) => value?.trim().toLowerCase() === approved;
  if (!matches(env.CONTACT_ENQUIRY_TO, APPROVED_CONTACT_ROUTING.to) || !matches(env.CONTACT_ENQUIRY_FROM, APPROVED_CONTACT_ROUTING.from)) return null;
  return APPROVED_CONTACT_ROUTING.to;
}
