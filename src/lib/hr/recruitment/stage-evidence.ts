import type { Prisma } from "@prisma/client";
import { assertRecruitmentStageAccess } from "./stage-access";
import { requireCurrentHandoverVerification } from "./verification-evidence";

/** Validate attributable handover evidence. A stage checkbox cannot create verification. */
export async function reconcileApprovedStageEvidence(tx: Prisma.TransactionClient, input: {
  organizationId: string; applicationId: string; actorUserId: string;
}) {
  await assertRecruitmentStageAccess(tx, { ...input, stage: 8 });
  const handover = await tx.hrRecruitmentHandover.findFirstOrThrow({
    where: { organizationId: input.organizationId, applicationId: input.applicationId },
  });
  await requireCurrentHandoverVerification(tx, { organizationId: input.organizationId, handoverId: handover.id });
  return { updated: [], handoverId: handover.id };
}
