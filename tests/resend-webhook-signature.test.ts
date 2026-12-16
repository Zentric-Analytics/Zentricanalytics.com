import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyResendWebhookSignature } from "../src/lib/hr/notifications/resend-webhook";

const secret = `whsec_${Buffer.from("synthetic webhook signing secret").toString("base64")}`;
const now = new Date("2035-02-02T12:00:00.000Z");
const eventId = "msg_synthetic_event_1";
const timestamp = String(Math.floor(now.getTime() / 1000));
const rawBody = '{"type":"email.delivered","data":{"email_id":"synthetic_provider_message"}}';
const signature = `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${eventId}.${timestamp}.${rawBody}`).digest("base64")}`;

describe("Resend webhook signature verification", () => {
  it("accepts a correct raw-body signature within the timestamp window", () => {
    expect(verifyResendWebhookSignature({ rawBody, eventId, timestamp, signature, secret, now })).toBe(true);
  });
  it("rejects body tampering, invalid signatures and stale or malformed headers", () => {
    expect(verifyResendWebhookSignature({ rawBody: `${rawBody} `, eventId, timestamp, signature, secret, now })).toBe(false);
    expect(verifyResendWebhookSignature({ rawBody, eventId, timestamp, signature: "v1,invalid", secret, now })).toBe(false);
    expect(verifyResendWebhookSignature({ rawBody, eventId, timestamp: String(Number(timestamp) - 301), signature, secret, now })).toBe(false);
    expect(verifyResendWebhookSignature({ rawBody, eventId: "invalid", timestamp, signature, secret, now })).toBe(false);
  });
});
