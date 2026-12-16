import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyResendWebhookSignature(input: { rawBody: string; eventId: string; timestamp: string; signature: string; secret: string; now?: Date }) {
  const now = input.now ?? new Date();
  if (!/^msg_[A-Za-z0-9_-]{1,128}$/.test(input.eventId) || !/^\d{10,12}$/.test(input.timestamp) || !input.secret.startsWith("whsec_")) return false;
  const timestamp = Number(input.timestamp) * 1000;
  if (!Number.isSafeInteger(timestamp) || Math.abs(now.getTime() - timestamp) > 5 * 60_000) return false;
  const key = Buffer.from(input.secret.slice("whsec_".length), "base64");
  if (!key.length) return false;
  const expected = createHmac("sha256", key).update(`${input.eventId}.${input.timestamp}.${input.rawBody}`).digest();
  return input.signature.split(/\s+/).some((part) => {
    const [version, encoded] = part.split(",", 2);
    if (version !== "v1" || !encoded) return false;
    let provided: Buffer;
    try { provided = Buffer.from(encoded, "base64"); } catch { return false; }
    return provided.length === expected.length && timingSafeEqual(provided, expected);
  });
}
