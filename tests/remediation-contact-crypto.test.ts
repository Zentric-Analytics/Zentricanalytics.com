import { expect, it } from 'vitest';
import { sealContactPayload, unsealContactPayload } from '../src/lib/contact-crypto';
import { sealHrCredential } from '../src/lib/hr/auth/crypto';
const first = Buffer.alloc(32, 1).toString('base64');
const second = Buffer.alloc(32, 2).toString('base64');
const env = { CONTACT_ENQUIRY_ENCRYPTION_KEYS: JSON.stringify({ first, second }), CONTACT_ENQUIRY_ACTIVE_KEY_ID: 'first' };

it('retains old-key reads while new writes select the rotated key', () => {
  const old = sealContactPayload('synthetic private draft', env);
  const rotated = { ...env, CONTACT_ENQUIRY_ACTIVE_KEY_ID: 'second' };
  const next = sealContactPayload('next draft', rotated);
  expect(old.startsWith('contact-v1.first.')).toBe(true);
  expect(next.startsWith('contact-v1.second.')).toBe(true);
  expect(unsealContactPayload(old, rotated)).toBe('synthetic private draft');
  expect(unsealContactPayload(next, rotated)).toBe('next draft');
  expect(sealContactPayload('next draft', rotated)).not.toBe(next);
});
it('authenticates the key ID and ciphertext and rejects retired keys', () => {
  const sealed = sealContactPayload('private', env);
  for (const modified of [sealed.replace('.first.', '.second.'), sealed.slice(0, -1) + (sealed.endsWith('A') ? 'B' : 'A'), sealed + '.extra']) {
    expect(() => unsealContactPayload(modified, env)).toThrow('CONTACT_ENCRYPTION_UNAVAILABLE');
  }
  expect(() => unsealContactPayload(sealed, { CONTACT_ENQUIRY_ENCRYPTION_KEYS: JSON.stringify({ second }) })).toThrow('CONTACT_ENCRYPTION_UNAVAILABLE');
});
it.each([{}, { CONTACT_ENQUIRY_ENCRYPTION_KEYS: '[]' }, { ...env, CONTACT_ENQUIRY_ACTIVE_KEY_ID: 'absent' }, { ...env, CONTACT_ENQUIRY_ENCRYPTION_KEYS: JSON.stringify({ first: 'bad secret value' }) }])('fails closed without exposing malformed configuration', invalid => {
  expect(() => sealContactPayload('private', invalid)).toThrow('CONTACT_ENCRYPTION_UNAVAILABLE');
});
it('requires explicit legacy-secret custody and never writes legacy envelopes', () => {
  const secret = 'synthetic-legacy-secret-'.repeat(3);
  const legacy = sealHrCredential('old draft', secret);
  expect(() => unsealContactPayload(legacy, env)).toThrow('CONTACT_ENCRYPTION_UNAVAILABLE');
  expect(unsealContactPayload(legacy, env, secret)).toBe('old draft');
  expect(() => unsealContactPayload(legacy, env, secret + 'wrong')).toThrow('CONTACT_ENCRYPTION_UNAVAILABLE');
});
