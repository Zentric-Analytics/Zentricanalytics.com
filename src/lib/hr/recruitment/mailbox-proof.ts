import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { appendHrAudit } from "../audit";
import { normalizeHrEmail } from "../auth/crypto";

type Client = Prisma.TransactionClient;
type MailboxIdentity = { id: string; organizationId: string; companyEmail: string | null };

const attestation = z.object({
  purpose: z.literal("zentric-mailbox-control-v1"),
  policyId: z.string().cuid(),
  organizationId: z.string().cuid(),
  employeeId: z.string().cuid(),
  email: z.string().email(),
  provider: z.string().min(1).max(100),
  receiptId: z.string().regex(/^[A-Za-z0-9_:.-]{16,128}$/),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
}).strict();
const signingKey = () => process.env.HR_MAILBOX_PROOF_SIGNING_KEY;

async function mailboxPolicy(tx: Client, employee: MailboxIdentity, now: Date) {
  const address = employee.companyEmail && normalizeHrEmail(employee.companyEmail);
  const secret = signingKey();
  if (!address || !address.includes("@") || !secret || secret.length < 32) return null;
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId: employee.organizationId }, select: { userId: true } });
  if (!owner) return null;
  const policies = await tx.hrEmployeeMailboxPolicy.findMany({ where: {
    organizationId: employee.organizationId, domain: address.split("@").at(-1)!, approvedById: owner.userId,
    effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
  }, take: 2 });
  const policy = policies.length === 1 ? policies[0] : null;
  return policy?.approvalReference.trim() ? policy : null;
}

export async function mailboxVerificationConfigured(tx: Client, employee: MailboxIdentity, now = new Date()) {
  return Boolean(await mailboxPolicy(tx, employee, now));
}

export async function verifiedEmployeeMailbox(tx: Client, employee: MailboxIdentity, now = new Date()) {
  const policy = await mailboxPolicy(tx, employee, now);
  if (!policy || !employee.companyEmail) return false;
  return Boolean(await tx.hrEmployeeMailboxProof.findFirst({
    where: {
      organizationId: employee.organizationId, employeeId: employee.id,
      companyEmail: normalizeHrEmail(employee.companyEmail), policyId: policy.id,
      verifiedAt: { lte: now }, expiresAt: { gt: now },
    },
    select: { id: true },
  }));
}

const invalidReceipt = () => new Error("The mailbox proof is invalid, expired, or belongs to a different employee.");

export function parseSignedMailboxAttestation(signedReceipt: string, key: string) {
  const [payload, signature, extra] = signedReceipt.split(".");
  if (extra !== undefined || !payload || payload.length > 3000 || !/^[A-Za-z0-9_-]+$/.test(payload) ||
      !signature || !/^[A-Za-z0-9_-]{43}$/.test(signature)) throw invalidReceipt();
  const supplied = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", key).update(payload).digest();
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw invalidReceipt();
  let decoded: unknown;
  try { decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { throw invalidReceipt(); }
  const parsed = attestation.safeParse(decoded);
  if (!parsed.success) throw invalidReceipt();
  return parsed.data;
}

export async function recordVerifiedEmployeeMailbox(
  tx: Client, employee: MailboxIdentity, verifiedById: string, signedReceipt: string, now = new Date(),
) {
  await tx.$queryRaw`SELECT "id" FROM "HrEmployee" WHERE "id" = ${employee.id}
    AND "organizationId" = ${employee.organizationId} FOR UPDATE`;
  const current = await tx.hrEmployee.findFirstOrThrow({
    where: { id: employee.id, organizationId: employee.organizationId }, select: { id: true, organizationId: true, companyEmail: true },
  });
  const policy = await mailboxPolicy(tx, current, now);
  const key = signingKey();
  if (!policy || !key || !current.companyEmail) throw new Error("Approved mailbox verification is not configured for this employee.");
  const email = normalizeHrEmail(current.companyEmail);
  const proof = parseSignedMailboxAttestation(signedReceipt, key);
  const issuedAt = new Date(proof.issuedAt);
  const expiresAt = new Date(proof.expiresAt);
  if (proof.policyId !== policy.id || proof.provider !== policy.provider || proof.organizationId !== current.organizationId ||
      proof.employeeId !== current.id || normalizeHrEmail(proof.email) !== email ||
      issuedAt < policy.effectiveFrom || issuedAt > now || expiresAt <= now) throw invalidReceipt();
  const receiptDigest = createHash("sha256").update(JSON.stringify([policy.id, proof.receiptId])).digest("hex");
  const prior = await tx.hrEmployeeMailboxProof.findUnique({ where: { receiptDigest } });
  if (prior) {
    if (prior.employeeId !== current.id || prior.companyEmail !== email || prior.organizationId !== current.organizationId) throw invalidReceipt();
    return prior.id;
  }
  const saved = await tx.hrEmployeeMailboxProof.create({ data: {
    organizationId: current.organizationId, employeeId: current.id, companyEmail: email, policyId: policy.id,
    receiptDigest, verifiedById, verifiedAt: now, expiresAt,
  } });
  await appendHrAudit(tx, {
    organizationId: current.organizationId, actorUserId: verifiedById, entityType: "HrEmployee", entityId: current.id,
    action: "hr.employee.mailbox_control.verified", newValues: { proofId: saved.id, policyId: policy.id },
  });
  return saved.id;
}
