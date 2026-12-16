import type { Prisma } from "@prisma/client";
import type { HrPermissionKey } from "@/lib/hr/permissions/catalog";
import { hasCurrentPrimaryAdminAuthority } from "@/lib/hr/permissions/primary-admin";

/** Primary administrator or the active HR Admin assigned to this employee's
 * exact recruitment vacancy. This does not grant Stage 8 approval authority. */
export async function hasEmployeeLifecycleAuthority(tx: Prisma.TransactionClient, input: {
  organizationId: string; actorUserId: string; employeeId: string; permission: HrPermissionKey;
}) {
  if (await hasCurrentPrimaryAdminAuthority(tx, input, input.permission)) return true;
  const actor = await tx.hrUser.findFirst({ where: {
    id: input.actorUserId, organizationId: input.organizationId, status: "ACTIVE", deletedAt: null, suspendedAt: null,
    roles: { some: { revokedAt: null, role: { organizationId: input.organizationId, key: "HR_ADMIN",
      permissions: { some: { permission: { organizationId: input.organizationId, key: input.permission } } } } } },
  }, select: { id: true } });
  if (!actor) return false;
  const employee = await tx.hrEmployee.findFirst({ where: {
    id: input.employeeId, organizationId: input.organizationId,
    recruitmentApplication: { is: { organizationId: input.organizationId, deletedAt: null, vacancyId: { not: null } } },
  }, select: { recruitmentApplication: { select: { vacancyId: true } } } });
  const vacancyId = employee?.recruitmentApplication?.vacancyId;
  if (!vacancyId) return false;
  return Boolean(await tx.hrVacancy.findFirst({ where: {
    id: vacancyId, organizationId: input.organizationId, responsibleHrUserId: actor.id, status: { not: "CANCELLED" },
  }, select: { id: true } }));
}
