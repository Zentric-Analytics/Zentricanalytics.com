import type { Prisma } from "@prisma/client";
import { appendHrAudit } from "../audit";
import { lockPublicationEligibility } from "./publication-lock";
import { lockHrAccountEligibility } from "./hr-authority-lock";
import { intakeHrFallback } from "./vacancy-intake";

/** Recover existing vacancies created before the opt-in Stage 1 HR fallback
 * was introduced. Never approve, publish, or grant a role as a side effect. */
export async function enableExistingVacancyHrFallback(tx: Prisma.TransactionClient, input: {
  organizationId: string; vacancyId: string; actorUserId: string; expectedVersion: number; reason: string;
}) {
  await lockPublicationEligibility(tx, input.organizationId, input.vacancyId);
  const vacancy = await tx.hrVacancy.findFirstOrThrow({ where: { id: input.vacancyId, organizationId: input.organizationId } });
  await lockHrAccountEligibility(tx, input.organizationId, input.actorUserId);
  const actor = await tx.hrUser.findFirst({ where: {
    id: input.actorUserId, organizationId: input.organizationId, status: "ACTIVE", deletedAt: null,
    roles: { some: { revokedAt: null, role: { organizationId: input.organizationId,
      permissions: { some: { permission: { organizationId: input.organizationId, key: "vacancy.publish" } } } } } },
  }, include: { roles: { where: { revokedAt: null }, include: { role: true } } } });
  const isPrimaryAdmin = actor?.isPrimaryAdmin && actor.roles.some(({ role }) => role.organizationId === input.organizationId && role.key === "ADMIN");
  if (!actor || (vacancy.createdById !== actor.id && !isPrimaryAdmin)) {
    throw new Error("Only the authorized vacancy creator or primary administrator may enable the HR reviewer fallback.");
  }
  if (vacancy.version !== input.expectedVersion) throw new Error("The vacancy changed. Reload and try again.");
  if (["CLOSED", "FILLED", "CANCELLED"].includes(vacancy.status)) throw new Error("A terminal vacancy cannot be changed.");
  if (vacancy.intakeHrFallbackEnabled) return;
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 1000) throw new Error("Enter a reason for enabling the HR reviewer fallback.");
  const reviewer = await tx.hrUser.findFirst({ where: { ...intakeHrFallback({ ...vacancy, intakeHrFallbackEnabled: true }), deletedAt: null }, select: { id: true } });
  if (!reviewer) throw new Error("Assign an active responsible HR person before enabling fallback.");
  const updated = await tx.hrVacancy.updateMany({ where: {
    id: vacancy.id, organizationId: input.organizationId, version: input.expectedVersion, intakeHrFallbackEnabled: false,
  }, data: { intakeHrFallbackEnabled: true, version: { increment: 1 }, updatedById: actor.id } });
  if (updated.count !== 1) throw new Error("The vacancy changed. Reload and try again.");
  await appendHrAudit(tx, { organizationId: input.organizationId, actorUserId: actor.id,
    entityType: "HrVacancy", entityId: vacancy.id, action: "hr.vacancy.intake_hr_fallback.enabled",
    previousValues: { intakeHrFallbackEnabled: false, version: vacancy.version },
    newValues: { intakeHrFallbackEnabled: true, version: vacancy.version + 1, responsibleHrUserId: reviewer.id }, reason });
}
