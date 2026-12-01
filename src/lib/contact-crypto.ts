import crypto from 'node:crypto';
import { unsealHrCredential } from './hr/auth/crypto';

type Environment = Record<string, string | undefined>;
const failure = () => new Error('CONTACT_ENCRYPTION_UNAVAILABLE');
const keyId = /^[A-Za-z0-9_-]{1,48}$/;
function keys(env: Environment) {
  try {
    const raw = env.CONTACT_ENQUIRY_ENCRYPTION_KEYS;
    if (!raw || raw.length > 10000) throw failure();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw failure();
    const entries = Object.entries(parsed);
    if (!entries.length || entries.length > 8) throw failure();
    const result = new Map<string, Buffer>();
    for (const [id, value] of entries) {
      if (!keyId.test(id) || typeof value !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(value)) throw failure();
      const bytes = Buffer.from(value, 'base64');
      if (bytes.length !== 32 || bytes.toString('base64') !== value) throw failure();
      result.set(id, bytes);
    }
    return result;
  } catch { throw failure(); }
}

/** New writes never derive encryption keys from session credentials. */
export function sealContactPayload(value: string, env: Environment = process.env) {
  const id = env.CONTACT_ENQUIRY_ACTIVE_KEY_ID ?? '';
  const key = keys(env).get(id);
  if (!keyId.test(id) || !key) throw failure();
  const prefix = `contact-v1.${id}`;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(prefix));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [prefix, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

/** Old key material must be retained until its rows have an approved disposition. */
export function unsealContactPayload(envelope: string, env: Environment = process.env, legacySecret?: string) {
  try {
    if (envelope.length > 100000) throw failure();
    const parts = envelope.split('.');
    if (parts.length === 3 && legacySecret) return unsealHrCredential(envelope, legacySecret);
    const [version, id, iv, tag, ciphertext] = parts;
    if (parts.length !== 5 || version !== 'contact-v1' || !keyId.test(id)) throw failure();
    const key = keys(env).get(id);
    if (!key) throw failure();
    for (const value of [iv, tag, ciphertext]) {
      if (!/^[A-Za-z0-9_-]*$/.test(value) || Buffer.from(value, 'base64url').toString('base64url') !== value) throw failure();
    }
    if (Buffer.from(iv, 'base64url').length !== 12 || Buffer.from(tag, 'base64url').length !== 16) throw failure();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(`${version}.${id}`));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
  } catch { throw failure(); }
}
