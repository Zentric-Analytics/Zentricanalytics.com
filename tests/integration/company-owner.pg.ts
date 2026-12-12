import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { establishInitialCompanyOwner } from "@/lib/hr/recruitment/company-owner";
import { readOrganizationRecruitmentReadiness } from "@/lib/hr/recruitment/recruitment-readiness";
import { readEmploymentStartReadiness, resolveEmploymentStart } from "@/lib/hr/recruitment/employment-start";

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/owner_readiness") throw new Error("Requires the disposable owner readiness database.");
  const [db] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (db.name !== "owner_readiness") throw new Error("Unexpected PostgreSQL database.");
});
afterAll(() => prisma.$disconnect());

it("requires verified primary authority, isolates tenants and preserves the first owner revision", async () => {
  const org = await prisma.hrOrganization.create({ data: { slug: randomUUID(), name: "Synthetic owner organization" } });
  const other = await prisma.hrOrganization.create({ data: { slug: randomUUID(), name: "Different synthetic tenant" } });
  const organizationId = org.id;
  const role = await prisma.hrRole.create({ data: { organizationId, key: "ADMIN", name: "Synthetic ADMIN" } });
  const perm = await prisma.hrPermission.create({ data: { organizationId, key: "settings.manage" } });
  await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: perm.id } });
  const [primary, regular] = await Promise.all([true, false].map(isPrimaryAdmin => prisma.hrUser.create({
    data: { organizationId, email: randomUUID() + "@example.test", status: "ACTIVE", isPrimaryAdmin,
      mfaEnabled: true, mfaSecretEncrypted: "synthetic-enrollment", roles: { create: { roleId: role.id } } },
  })));

  const establish = (actorUserId: string, tenant = organizationId) => prisma.$transaction(tx =>
    establishInitialCompanyOwner(tx, { organizationId: tenant, actorUserId }, "Explicit synthetic initial authority"));
  await expect(establish(regular.id)).rejects.toThrow("primary administrator");
  await expect(establish(primary.id, other.id)).rejects.toThrow("primary administrator");
  await prisma.hrUser.update({ where: { id: primary.id }, data: { mfaEnabled: false } });
  await expect(establish(primary.id)).rejects.toThrow("enrolled MFA");
  await prisma.hrUser.update({ where: { id: primary.id }, data: { mfaEnabled: true } });
  expect(await readOrganizationRecruitmentReadiness(prisma, organizationId)).toMatchObject({ eligiblePrimaryAdmins: 1, ownerRevision: null });

  const results = await Promise.allSettled([establish(primary.id), establish(primary.id)]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  await expect(establish(primary.id)).rejects.toThrow("already exists at revision 1");
  expect(await prisma.hrFinalHiringOwner.findUnique({ where: { organizationId } })).toMatchObject({ userId: primary.id, revision: 1 });
  expect(await prisma.hrFinalHiringOwner.findUnique({ where: { organizationId: other.id } })).toBeNull();
  expect(await prisma.hrAuditEvent.count({ where: { organizationId, action: "hr.recruitment.company_owner.established" } })).toBe(1);
  expect(await readOrganizationRecruitmentReadiness(prisma, organizationId)).toMatchObject({ ownerRevision: 1, ownerEligible: true });
});

it("keeps both employment start modes subject to a current worksite policy", async () => {
  const org = await prisma.hrOrganization.findUniqueOrThrow({ where: { slug: "zentric-analytics" } });
  const worksite = await prisma.hrLocation.findFirstOrThrow({ where: { organizationId: org.id } });
  const owner = await prisma.hrUser.findFirstOrThrow({ where: { organizationId: org.id, isPrimaryAdmin: true } });
  // Use a second synthetic organization so this test never configures the browser fixture.
  const tenant = await prisma.hrOrganization.create({ data: { slug: randomUUID(), name: "Synthetic worksite policy tenant" } });
  const organizationId = tenant.id;
  const user = await prisma.hrUser.create({ data: { organizationId, email: randomUUID() + "@example.test", status: "ACTIVE" } });
  const legalEntity = await prisma.hrLegalEntity.create({ data: { organizationId, code: "TEST", name: "Synthetic entity", countryCode: "NG",
    defaultCurrency: "NGN", timezone: worksite.timezone, effectiveFrom: new Date("2020-01-01") } });
  const location = await prisma.hrLocation.create({ data: { organizationId, legalEntityId: legalEntity.id, code: "TEST",
    name: "Synthetic worksite", countryCode: "NG", locationType: "HEAD_OFFICE", timezone: worksite.timezone, effectiveFrom: new Date("2020-01-01") } });
  const scope = { organizationId, worksiteId: location.id, legalEntityId: legalEntity.id };
  const date = { kind: "DATE_TIME" as const, date: "2035-02-02", time: "09:17" };
  expect((await readEmploymentStartReadiness(prisma, scope)).issue).toBe("owner_missing");
  await expect(resolveEmploymentStart(prisma, scope, date)).rejects.toThrow("Company owner authority");
  expect(owner.organizationId).not.toBe(organizationId);
  await prisma.hrFinalHiringOwner.create({ data: { organizationId, userId: user.id } });
  expect((await readEmploymentStartReadiness(prisma, scope)).issue).toBe("policy_missing");
  await expect(resolveEmploymentStart(prisma, scope, date)).rejects.toThrow("policy approved by the company owner");
  const policy = await prisma.hrEmploymentStartPolicy.create({ data: {
    organizationId, worksiteId: location.id, approvedById: user.id, revision: 1, timezone: location.timezone,
    effectiveFrom: new Date("2020-01-01"), approvedAt: new Date("2020-01-01"), approvalReference: "Synthetic test policy",
    dateOnlyLocalTime: "08:00", lateMode: "MANUAL_REVIEW", scheduledGraceMinutes: 17,
  } });
  expect((await readEmploymentStartReadiness(prisma, scope)).issue).toBeNull();
  expect(await resolveEmploymentStart(prisma, scope, date)).toMatchObject({
    startPolicyId: policy.id, startLocalTime: "09:17", startLateMode: "MANUAL_REVIEW", startGraceMinutes: 17,
  });
  expect(await resolveEmploymentStart(prisma, scope, { kind: "DATE_ONLY", date: date.date })).toMatchObject({
    startPolicyId: policy.id, startLocalTime: null, startKind: "DATE_ONLY",
  });
});
