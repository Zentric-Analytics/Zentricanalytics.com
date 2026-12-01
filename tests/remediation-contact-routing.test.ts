import { expect, it } from 'vitest';
import { contactDeliveryDestination } from '../src/lib/contact-policy';
const approved = { CONTACT_ENQUIRY_DELIVERY_ENABLED: 'true', CONTACT_ENQUIRY_TO: 'support@zentricanalytics.com', CONTACT_ENQUIRY_FROM: 'noreply@zentricanalytics.com' };
it('requires explicit activation and exactly the approved routing', () => {
  expect(contactDeliveryDestination(approved)).toBe('support@zentricanalytics.com');
  for (const override of [{ CONTACT_ENQUIRY_DELIVERY_ENABLED: undefined }, { CONTACT_ENQUIRY_DELIVERY_ENABLED: 'false' }, { CONTACT_ENQUIRY_TO: 'careers@zentricanalytics.com' }, { CONTACT_ENQUIRY_FROM: 'other@zentricanalytics.com' }, { CONTACT_ENQUIRY_TO: 'support@zentricanalytics.com\r\nBcc: outsider@example.test' }]) expect(contactDeliveryDestination({ ...approved, ...override })).toBeNull();
});
