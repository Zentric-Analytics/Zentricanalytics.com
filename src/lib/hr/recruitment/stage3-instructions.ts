import { enqueueStage3Release } from "./stage3-publication";
import type { Prisma } from "@prisma/client";
import { parseStage3Metadata, stage3IncludesInterview, type Stage3InstructionInput } from "@/lib/hiring";
import { assertRecruitmentStageAccess } from "./stage-access";
import { hasStage3InstructionResponse } from "@/lib/candidate-submission";
import { isCurrentRecruitmentStage } from "./stage-review";

export class Stage3InstructionConflict extends Error {
  constructor(readonly code: "closed" | "changed" | "response_exists") { super(code); }
}

export async function releaseStage3Instructions(tx: Prisma.TransactionClient, scope: {
  applicationId: string; organizationId: string; actorUserId: string; actorEmail: string;
}, instructions: Stage3InstructionInput, expectedRevision: string) {
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${scope.applicationId}
    AND "organizationId" = ${scope.organizationId} FOR UPDATE`;
  const app = await assertRecruitmentStageAccess(tx, { ...scope, stage: 3 });
  const stage = await tx.hiringStage.findFirst({ where: { applicationId: app.id, stageOrder: 3 } });
  if (!isCurrentRecruitmentStage(app, 3) || !stage ||
      !["Available", "In Progress", "Correction Requested", "Submitted", "Under Review"].includes(stage.status)) {
    throw new Stage3InstructionConflict("closed");
  }
  const previous = parseStage3Metadata(stage.metadata);
  if (previous.releasedAt && Object.entries(instructions).every(([field, value]) =>
    (previous[field as keyof Stage3InstructionInput] ?? (typeof value === "boolean" ? false : "")) === value
  )) {
    return { operation: "unchanged" as const, applicationReference: app.applicationId, metadata: previous };
  }
  if ((previous.updatedAt ?? previous.releasedAt ?? "") !== expectedRevision) {
    throw new Stage3InstructionConflict("changed");
  }

  const addsResponseRequirement = (!previous.requiresUpload && instructions.requiresUpload) ||
    (!previous.requiresCandidateResponse && instructions.requiresCandidateResponse);
  if (addsResponseRequirement && stage.status !== "Correction Requested" && await hasStage3InstructionResponse(tx, stage.id)) {
    throw new Stage3InstructionConflict("response_exists");
  }
  const now = new Date();
  const metadata = {
    ...previous, ...instructions,
    releasedAt: previous.releasedAt ?? now.toISOString(),
    releasedByAdminEmail: previous.releasedByAdminEmail ?? scope.actorEmail,
    updatedAt: now.toISOString(),
  };
  const awaitingResponse = stage.status === "Available" || stage.status === "In Progress";
  const status = stage3IncludesInterview(instructions.screeningType) ? "Interview Scheduled"
    : instructions.screeningType === "Assessment" ? "Assessment Required" : "Screening";
  await tx.hiringStage.update({
    where: { id: stage.id },
    data: { metadata, status: awaitingResponse ? "In Progress" : stage.status, unlockedAt: stage.unlockedAt ?? now },
  });
  await tx.jobApplication.update({
    where: { id: app.id, organizationId: scope.organizationId },
    data: { ...(awaitingResponse ? { status } : {}), version: { increment: 1 } },
  });
  await tx.auditLog.create({
    data: {
      applicationId: app.id, actorType: "admin", actorRef: scope.actorEmail,
      action: previous.releasedAt ? "Admin updated Stage 3 instructions" : "Admin released Stage 3 instructions",
      metadata: {
        screeningType: instructions.screeningType,
        requiresCandidateResponse: instructions.requiresCandidateResponse, requiresUpload: instructions.requiresUpload,
        previousRevision: previous.updatedAt ?? previous.releasedAt ?? null, revision: metadata.updatedAt,
      },
    },
  });
  const notificationQueued = await enqueueStage3Release(tx, scope, { initial: !previous.releasedAt, revision: metadata.updatedAt });
  return { operation: previous.releasedAt ? "updated" as const : "released" as const,
    applicationReference: app.applicationId, metadata, notificationQueued };
}
