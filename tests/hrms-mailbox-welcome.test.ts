import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseSignedMailboxAttestation } from "../src/lib/hr/recruitment/mailbox-proof";

const key = "synthetic-key-for-a-pure-mailbox-parser-test";
const payload = {
  purpose: "zentric-mailbox-control-v1",
  policyId: "c000000000000000000000001",
  organizationId: "c000000000000000000000002",
  employeeId: "c000000000000000000000003",
  email: "fictional@example.test",
  provider: "synthetic-provider",
  receiptId: "synthetic-receipt-id",
  issuedAt: "2027-01-02T09:00:00.000Z",
  expiresAt: "2027-01-02T10:00:00.000Z",
};

function sign(value: unknown) {
  const body = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}

describe("mailbox-control receipt contract", () => {
  it("requires an integrity-protected proof for the dedicated mailbox purpose", () => {
    expect(parseSignedMailboxAttestation(sign(payload), key)).toEqual(payload);
    expect(() => parseSignedMailboxAttestation(sign(payload), "wrong-fixture-key")).toThrow("invalid");
    expect(() => parseSignedMailboxAttestation(sign({ ...payload, purpose: "invitation" }), key)).toThrow("invalid");
  });

  it("rejects extra credential fields even in a signed provider receipt", () => {
    expect(() => parseSignedMailboxAttestation(sign({ ...payload, password: "fake-value" }), key)).toThrow("invalid");
  });
});
