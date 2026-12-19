import crypto from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "../../src/lib/prisma";
import { requestPasswordReset, consumePasswordReset, PasswordResetError } from "../../src/lib/hr/auth/password-reset";
import { hashOpaqueToken, sealHrCredential, unsealHrCredential } from "../../src/lib/hr/auth/crypto";
import { POST as captureResetLink } from "../../src/app/hr/password-reset/consume/route";
import { persistReadyForFutureStart } from "../../src/lib/hr/recruitment/prehire";

const integrationEnabled = process.env.HRMS_ACCOUNT_RECOVERY_TEST === "true";
const target = new URL(process.env.DATABASE_URL ?? "postgresql://missing/missing");
if (integrationEnabled) expect([process.env.APP_ENV, target.hostname, target.port, target.pathname]).toEqual(["test", "127.0.0.1", "55449", "/zentric_hrms_account_recovery_test"]);
const databaseTest = integrationEnabled ? it : it.skip;
const secret = "local-synthetic-hrms-recovery-test-secret-at-least-32-chars";
process.env.AUTH_SECRET = secret;
const run = crypto.randomUUID();
const slug = `hrms-recovery-${run}`;
let organizationId = "";
let userId = "";
afterAll(async () => { await prisma.$disconnect(); });

async function setup() {
  const organization = await prisma.hrOrganization.create({ data: { slug: `${slug}-${crypto.randomUUID()}`, name: "Synthetic local recovery test" } });
  organizationId = organization.id;
  const user = await prisma.hrUser.create({ data: { organizationId, email: `employee-${run}@example.test`, status: "ACTIVE", passwordHash: "prior-hash-for-fixture", mfaEnabled: true, mfaSecretEncrypted: sealHrCredential("synthetic-existing-mfa-secret") } });
  userId = user.id;
  await prisma.hrSession.create({ data: { userId, tokenHash: crypto.randomBytes(32).toString("hex"), expiresAt: new Date(Date.now() + 60_000) } });
  return user;
}

async function rawTokenFromLatestMessage() {
  const row = await prisma.hrEmailOutbox.findFirstOrThrow({ where: { organizationId, template: "hr-password-reset" }, orderBy: { createdAt: "desc" } });
  const payload = row.payload as { credentialEnvelope?: unknown };
  expect(typeof payload.credentialEnvelope).toBe("string");
  return { row, raw: unsealHrCredential(payload.credentialEnvelope as string) };
}

databaseTest("issues a hashed 30-minute link, allows scanner validation without consuming it, then atomically resets and preserves MFA", async () => {
  const user = await setup();
  await requestPasswordReset(organizationId, user.email);
  const { row, raw } = await rawTokenFromLatestMessage();
  expect(row.subject).toBe("Reset your Zentric HRMS password");
  expect(row.messageExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);
  const token = await prisma.hrPasswordResetToken.findUniqueOrThrow({ where: { tokenHash: hashOpaqueToken(raw) } });
  expect(token.status).toBe("ACTIVE"); expect(token.tokenHash).not.toContain(raw);
  const response = await captureResetLink(new NextRequest("https://staging.zentricanalytics.com/hr/password-reset/consume", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: raw }) }));
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
  expect((await prisma.hrPasswordResetToken.findUniqueOrThrow({ where: { id: token.id } })).status).toBe("ACTIVE");
  const before = await prisma.hrUser.findUniqueOrThrow({ where: { id: userId }, select: { mfaEnabled: true, mfaSecretEncrypted: true } });
  await consumePasswordReset(raw, "Synthetic-New-Password-123", "Synthetic-New-Password-123");
  const after = await prisma.hrUser.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true, mfaEnabled: true, mfaSecretEncrypted: true } });
  expect(after.passwordHash).not.toBe("prior-hash-for-fixture"); expect(after.mfaEnabled).toBe(before.mfaEnabled); expect(after.mfaSecretEncrypted).toBe(before.mfaSecretEncrypted);
  expect(await prisma.hrSession.count({ where: { userId, revokedAt: { not: null } } })).toBe(1);
  await expect(consumePasswordReset(raw, "Synthetic-New-Password-123", "Synthetic-New-Password-123")).rejects.toBeInstanceOf(PasswordResetError);
});

databaseTest("replacement revokes the prior token and concurrent consumption permits only one winner", async () => {
  const user = await setup();
  await requestPasswordReset(organizationId, user.email);
  const first = await rawTokenFromLatestMessage();
  await requestPasswordReset(organizationId, user.email);
  const second = await rawTokenFromLatestMessage();
  expect((await prisma.hrPasswordResetToken.findUniqueOrThrow({ where: { tokenHash: hashOpaqueToken(first.raw) } })).status).toBe("REVOKED");
  expect((await prisma.hrPasswordResetToken.findUniqueOrThrow({ where: { tokenHash: hashOpaqueToken(second.raw) } })).status).toBe("ACTIVE");
  const results = await Promise.allSettled([
    consumePasswordReset(second.raw, "Synthetic-New-Password-456", "Synthetic-New-Password-456"),
    consumePasswordReset(second.raw, "Synthetic-New-Password-789", "Synthetic-New-Password-789"),
  ]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
});

databaseTest("expired and suspended-account reset links are rejected", async () => {
  const user = await setup();
  const nonexistent = await requestPasswordReset(organizationId, `missing-${run}@example.test`);
  expect(nonexistent.issued).toBe(false);
  await requestPasswordReset(organizationId, user.email);
  const expired = await rawTokenFromLatestMessage();
  await prisma.hrPasswordResetToken.update({ where: { tokenHash: hashOpaqueToken(expired.raw) }, data: { expiresAt: new Date(Date.now() - 1) } });
  const expiredResponse = await captureResetLink(new NextRequest("https://staging.zentricanalytics.com/hr/password-reset/consume", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: expired.raw }) }));
  expect(expiredResponse.status).toBe(400);
  await expect(consumePasswordReset(expired.raw, "Synthetic-New-Password-456", "Synthetic-New-Password-456")).rejects.toBeInstanceOf(PasswordResetError);
  await requestPasswordReset(organizationId, user.email);
  const suspended = await rawTokenFromLatestMessage();
  await prisma.hrUser.update({ where: { id: userId }, data: { status: "SUSPENDED" } });
  const suspendedResponse = await captureResetLink(new NextRequest("https://staging.zentricanalytics.com/hr/password-reset/consume", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: suspended.raw }) }));
  expect(suspendedResponse.status).toBe(400);
  await expect(consumePasswordReset(suspended.raw, "Synthetic-New-Password-789", "Synthetic-New-Password-789")).rejects.toBeInstanceOf(PasswordResetError);
});

databaseTest("commits READY_FOR_START with a retry disposition instead of rolling the transition back", async () => {
  const org = await prisma.hrOrganization.create({ data: { slug: `${slug}-activation-${crypto.randomUUID()}`, name: "Synthetic activation test" } });
  organizationId = org.id;
  const actor = await prisma.hrUser.create({ data: { organizationId, email: `activation-${run}@example.test`, status: "ACTIVE" } });
  const employee = await prisma.hrEmployee.create({ data: { organizationId, userId: actor.id, employeeNumber: `TEST-${run.slice(0, 8)}`, legalFirstName: "Synthetic", lastName: "Employee", employmentStatus: "PRE_HIRE" } });
  const leaseId = crypto.randomUUID();
  await prisma.hrRecruitmentActivation.create({ data: { organizationId, employeeId: employee.id, source: "AUTHENTICATION", idempotencyKey: `employee-activation:${employee.id}`, leaseId, leaseExpiresAt: new Date(Date.now() + 90_000) } });
  const now = new Date();
  await prisma.$transaction(tx => persistReadyForFutureStart(tx, { organizationId, employeeId: employee.id, actorUserId: actor.id, source: "AUTHENTICATION", now, leaseId, currentStatus: "PRE_HIRE" }));
  expect((await prisma.hrEmployee.findUniqueOrThrow({ where: { id: employee.id } })).employmentStatus).toBe("READY_FOR_START");
  expect(await prisma.hrEmployeeStatusHistory.count({ where: { employeeId: employee.id, newStatus: "READY_FOR_START" } })).toBe(1);
  const activation = await prisma.hrRecruitmentActivation.findUniqueOrThrow({ where: { employeeId: employee.id } });
  expect(activation.disposition).toBe("BLOCKED"); expect(activation.leaseId).toBeNull(); expect(activation.nextAttemptAt!.getTime()).toBeGreaterThan(now.getTime());
  const secondLease = crypto.randomUUID();
  await prisma.hrRecruitmentActivation.update({ where: { employeeId: employee.id }, data: { leaseId: secondLease, leaseExpiresAt: new Date(Date.now() + 90_000) } });
  await prisma.$transaction(tx => persistReadyForFutureStart(tx, { organizationId, employeeId: employee.id, source: "SCHEDULED_JOB", now, leaseId: secondLease, currentStatus: "READY_FOR_START" }));
  expect(await prisma.hrEmployeeStatusHistory.count({ where: { employeeId: employee.id, newStatus: "READY_FOR_START" } })).toBe(1);
});
