import type { Prisma, Stage3InstructionDraft } from "@prisma/client";
import { parseStage3Metadata, stage3IncludesInterview, stage3InstructionSchema, type Stage3InstructionInput } from "@/lib/hiring";
import { sha256 } from "@/lib/security";
import { assertRecruitmentStageAccess } from "./stage-access";
import { hasStage3InstructionResponse } from "@/lib/candidate-submission";
import { isCurrentRecruitmentStage } from "./stage-review";
import type { Stage3Draft } from "./stage3-form-state";
import { enqueueStage3Release } from "./stage3-publication";

type Scope = { applicationId: string; organizationId: string; actorUserId: string; actorEmail: string };
type Revisions = { expectedRevision: string; expectedDraftRevision: string };

export class Stage3InstructionConflict extends Error {
  constructor(readonly code: "closed" | "changed" | "response_exists" | "unchanged") { super(code); }
}

// Bind a review to the stage, published revision, edit sequence and exact validated
// content. Parsing also gives us consistent field order after a JSONB round trip.
export function stage3DraftSummary(row: Stage3InstructionDraft): Stage3Draft {
  const instructions = stage3InstructionSchema.parse(row.instructions);
  const revision = sha256(JSON.stringify([row.stageId, row.baseRevision, row.version, instructions]));
  return { instructions, version: row.version, revision };
}

async function currentInstructions(tx: Prisma.TransactionClient, scope: Scope, expected: Revisions) {
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${scope.applicationId}
    AND "organizationId" = ${scope.organizationId} FOR UPDATE`;
  const app = await assertRecruitmentStageAccess(tx, { ...scope, stage: 3 });
  const stage = await tx.hiringStage.findFirst({
    where: { applicationId: app.id, stageOrder: 3 }, include: { stage3Draft: true },
  });
  if (!isCurrentRecruitmentStage(app, 3) || !stage ||
      !["Available", "In Progress", "Correction Requested", "Submitted", "Under Review"].includes(stage.status)) {
    throw new Stage3InstructionConflict("closed");
  }
  const previous = parseStage3Metadata(stage.metadata);
  const baseRevision = previous.updatedAt ?? previous.releasedAt ?? "";
  const draft = stage.stage3Draft && stage3DraftSummary(stage.stage3Draft);
  if (baseRevision !== expected.expectedRevision || (draft?.revision ?? "") !== expected.expectedDraftRevision ||
      (stage.stage3Draft && stage.stage3Draft.baseRevision !== baseRevision)) {
    throw new Stage3InstructionConflict("changed");
  }
  return { app, stage, previous, baseRevision, draft };
}

async function checkResponseRequirements(tx: Prisma.TransactionClient, current: Awaited<ReturnType<typeof currentInstructions>>,
  instructions: Stage3InstructionInput) {
  const { stage, previous } = current;
  const addsResponseRequirement = (!previous.requiresUpload && instructions.requiresUpload) ||
    (!previous.requiresCandidateResponse && instructions.requiresCandidateResponse);
  if (addsResponseRequirement && stage.status !== "Correction Requested" && await hasStage3InstructionResponse(tx, stage.id)) {
    throw new Stage3InstructionConflict("response_exists");
  }
}

export async function saveStage3Draft(tx: Prisma.TransactionClient, scope: Scope, expected: Revisions, input: Stage3InstructionInput) {
  const current = await currentInstructions(tx, scope, expected);
  const { app, stage, previous, baseRevision, draft } = current;
  const instructions = stage3InstructionSchema.parse(input);
  if (previous.releasedAt && Object.entries(instructions).every(([field, value]) =>
    (previous[field as keyof Stage3InstructionInput] ?? (typeof value === "boolean" ? false : "")) === value
  )) throw new Stage3InstructionConflict("unchanged");
  await checkResponseRequirements(tx, current, instructions);

  const values = { instructions, version: (draft?.version ?? 0) + 1, baseRevision, updatedByUserId: scope.actorUserId };
  const saved = stage3DraftSummary(await tx.stage3InstructionDraft.upsert({
    where: { stageId: stage.id }, create: { stageId: stage.id, ...values }, update: values,
  }));
  await tx.auditLog.create({ data: {
    applicationId: app.id, actorType: "admin", actorRef: scope.actorEmail, action: "Admin saved Stage 3 instruction draft",
    metadata: { draftVersion: saved.version, draftRevision: saved.revision },
  } });
  return saved;
}

export async function releaseStage3Instructions(tx: Prisma.TransactionClient, scope: Scope, expected: Revisions) {
  const current = await currentInstructions(tx, scope, expected);
  const { app, stage, previous, draft } = current;
  if (!draft) throw new Stage3InstructionConflict("changed");
  const instructions = draft.instructions;
  // Candidate submissions may have changed since the draft was saved.
  await checkResponseRequirements(tx, current, instructions);
  const lastRevision = Date.parse(current.baseRevision);
  const now = new Date(Math.max(Date.now(), Number.isFinite(lastRevision) ? lastRevision + 1 : 0));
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
  // Consume the reviewed working copy atomically with publication and the outbox.
  await tx.stage3InstructionDraft.delete({ where: { stageId: stage.id, version: draft.version } });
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
        draftVersion: draft.version, draftRevision: draft.revision,
      },
    },
  });
  const notificationQueued = await enqueueStage3Release(tx, scope, { initial: !previous.releasedAt, revision: metadata.updatedAt });
  return { operation: previous.releasedAt ? "updated" as const : "released" as const,
    applicationReference: app.applicationId, metadata, notificationQueued };
}
