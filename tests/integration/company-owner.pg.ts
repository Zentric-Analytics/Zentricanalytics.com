import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { establishInitialCompanyOwner } from "@/lib/hr/recruitment/company-owner";
import { readOrganizationRecruitmentReadiness } from "@/lib/hr/recruitment/recruitment-readiness";

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
  if (url.hostname !== "127.0.0.1" || (url.pathname !== "/owner_readiness" && !(url.port === "55439" && (url.pathname === "/zentric_purge_acceptance_final" || url.pathname === "/zentric_final_release_acceptance_20261214")))) throw new Error("Requires the disposable owner readiness database.");
  const [db] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (db.name !== url.pathname.slice(1)) throw new Error("Unexpected PostgreSQL database.");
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
