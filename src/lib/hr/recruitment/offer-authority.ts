import type { Prisma } from "@prisma/client";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";
import { assertRecruitmentStageAccess } from "./stage-access";
import { OfferInputError } from "./offer-input";

export async function requireOfferStageAccess(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; actorUserId: string; applicationId: string },
  permission: "offer.create" | "offer.submit" | "offer.issue",
) {
  if (!await hasCurrentPrimaryAdminAuthority(tx, input, permission)) {
    return assertRecruitmentStageAccess(tx, { ...input, stage: 3 });
  }
  return tx.jobApplication.findFirstOrThrow({
    where: { id: input.applicationId, organizationId: input.organizationId, deletedAt: null },
  });
}

export async function assertOfferStage(tx: Prisma.TransactionClient, application: {
  id: string; currentStageOrder: number; status: string; recruitmentStatus: string | null;
}) {
  if (application.currentStageOrder !== 4 || ["Withdrawn", "Rejected", "Hired"].includes(application.status) ||
      ["WITHDRAWN", "REJECTED", "HIRED", "ON_HOLD"].includes(application.recruitmentStatus ?? "")) {
    throw new OfferInputError("applicationId", "The application must be active at Stage 4 to manage the offer.");
  }
  const screening = await tx.hiringStage.findFirst({
    where: { applicationId: application.id, stageOrder: 3, status: { in: ["Approved", "Completed"] } }, select: { id: true },
  });
  if (!screening) throw new OfferInputError("applicationId", "Complete Stage 3 review before managing the offer.");
}
