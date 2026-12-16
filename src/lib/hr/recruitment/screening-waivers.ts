import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { appendHrAudit } from "../audit";
import { assertRecruitmentStageAccess } from "./stage-access";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";

type Tx = Prisma.TransactionClient;
type Scope = { organizationId: string; applicationId: string };
type Kind = "INTERVIEW" | "ASSESSMENT";
type ScreenActivity = { id: string; version: number };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function classifyScreeningWaiver(input: {
  outcome: string; activityVersion: number; currentVersion: number; expiresAt: Date;
  policyIsCurrent: boolean; evidenceMatches: boolean;
}, now = new Date()) {
  if (input.expiresAt <= now || !input.policyIsCurrent || !input.evidenceMatches || input.activityVersion !== input.currentVersion) return "EXPIRED";
  return input.outcome === "APPROVED" ? "WAIVED" : "REJECTED";
}

export async function readScreeningWaivers(tx: Tx, scope: Scope, activities: Array<{ kind: Kind; activity: ScreenActivity }>, now = new Date()) {
  if (!activities.length) return [];
  const [owner, decisions] = await Promise.all([
    tx.hrFinalHiringOwner.findUnique({ where: { organizationId: scope.organizationId } }),
    tx.hrRecruitmentScreeningWaiverDecision.findMany({
      where: { ...scope, OR: activities.map(({ kind, activity }) => ({ activityKind: kind, activityId: activity.id })) },
      orderBy: [{ decidedAt: "desc" }, { id: "desc" }],
    }),
  ]);
  const latest = activities.map(({ kind, activity }) => ({
    kind, activity, decision: decisions.find(row => row.activityKind === kind && row.activityId === activity.id),
  }));
  const [policies, notes, activeActors] = await Promise.all([
    tx.hrRecruitmentScreeningWaiverPolicy.findMany({
      where: { organizationId: scope.organizationId, id: { in: decisions.map(row => row.policyId) },
        ownerUserId: owner?.userId ?? "", ownerRevision: owner?.revision ?? -1, revokedAt: null,
        effectiveFrom: { lte: now }, expiresAt: { gt: now } },
    }),
    tx.adminNote.findMany({ where: { applicationId: scope.applicationId, id: { in: decisions.map(row => row.evidenceNoteId) } }, select: { id: true, note: true } }),
    tx.hrUser.findMany({ where: { id: { in: decisions.map(row => row.actorUserId) }, organizationId: scope.organizationId, status: "ACTIVE",
      deletedAt: null, mfaEnabled: true, mfaSecretEncrypted: { not: null } }, select: { id: true } }),
  ]);
  return latest.map(({ kind, activity, decision }) => {
    if (!decision) return { activityKind: kind, activityId: activity.id, status: "PENDING" as const, decisionId: null };
    const note = notes.find(row => row.id === decision.evidenceNoteId);
    return {
      activityKind: kind, activityId: activity.id, decisionId: decision.id,
      status: classifyScreeningWaiver({
        outcome: decision.outcome, activityVersion: decision.activityVersion, currentVersion: activity.version, expiresAt: decision.expiresAt,
        policyIsCurrent: activeActors.some(actor => actor.id === decision.actorUserId) && policies.some(policy =>
          policy.id === decision.policyId && policy.activityKind === kind && policy.conditionCode === decision.conditionCode &&
          decision.actorUserId === (policy.authorizedActorId ?? policy.ownerUserId)),
        evidenceMatches: Boolean(note && digest(note.note) === decision.evidenceDigest),
      }, now),
    };
  });
}

export async function recordScreeningWaiver(tx: Tx, input: Scope & {
  actorUserId: string; activityKind: Kind; activityId: string; expectedVersion: number; policyId: string;
  outcome: "APPROVED" | "REJECTED"; reason: string; evidenceNoteId: string;
}, now = new Date()) {
  await tx.$queryRaw`SELECT id FROM "JobApplication" WHERE id = ${input.applicationId}
    AND "organizationId" = ${input.organizationId} FOR UPDATE`;
  const application = await tx.jobApplication.findFirstOrThrow({ where: {
    id: input.applicationId, organizationId: input.organizationId, currentStageOrder: 3, deletedAt: null,
  } });
  if (["Withdrawn", "Rejected", "Hired"].includes(application.status) ||
      ["ON_HOLD", "WITHDRAWN", "REJECTED"].includes(application.recruitmentStatus ?? "")) throw new Error("Screening is closed for this application.");
  await tx.$queryRaw`SELECT "organizationId" FROM "HrFinalHiringOwner" WHERE "organizationId" = ${input.organizationId} FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "HrRecruitmentScreeningWaiverPolicy" WHERE id = ${input.policyId}
    AND "organizationId" = ${input.organizationId} FOR SHARE`;
  const owner = await tx.hrFinalHiringOwner.findUnique({ where: { organizationId: input.organizationId } });
  const policy = owner && await tx.hrRecruitmentScreeningWaiverPolicy.findFirst({ where: {
    id: input.policyId, organizationId: input.organizationId, activityKind: input.activityKind,
    ownerUserId: owner.userId, ownerRevision: owner.revision, revokedAt: null,
    effectiveFrom: { lte: now }, expiresAt: { gt: now }, approvalReference: { not: "" },
  } });
  const primaryAdmin = await hasCurrentPrimaryAdminAuthority(tx, input, "application.review");
  if (!owner || !policy || (input.actorUserId !== (policy.authorizedActorId ?? owner.userId) && !primaryAdmin)) {
    throw new Error("This waiver requires a current owner-approved condition and the assigned decision maker.");
  }
  const actor = await tx.hrUser.findFirst({ where: {
    id: input.actorUserId, organizationId: input.organizationId, status: "ACTIVE", deletedAt: null,
    mfaEnabled: true, mfaSecretEncrypted: { not: null },
  }, select: { id: true } });
  if (!actor) throw new Error("An active authenticated account with MFA is required for waiver decisions.");
  if (input.actorUserId !== owner.userId && !primaryAdmin) {
    await assertRecruitmentStageAccess(tx, { ...input, stage: 3 });
    if (!await tx.hrUserRole.findFirst({ where: {
      userId: input.actorUserId, revokedAt: null, role: { organizationId: input.organizationId,
        permissions: { some: { permission: { organizationId: input.organizationId, key: "application.review" } } } },
    }, select: { id: true } })) throw new Error("Current scoped review permission is required.");
  }
  const scope = { organizationId: input.organizationId, applicationId: input.applicationId };
  const select = { id: true, version: true } as const;
  const where = { ...scope, id: input.activityId, status: "CANCELLED", version: input.expectedVersion };
  const [activity, replacement, note] = await Promise.all([
    input.activityKind === "INTERVIEW" ? tx.hrInterview.findFirst({ where, select }) : tx.hrAssessment.findFirst({ where, select }),
    input.activityKind === "INTERVIEW"
      ? tx.hrInterview.findFirst({ where: { ...scope, replacesInterviewId: input.activityId }, select: { id: true } })
      : tx.hrAssessment.findFirst({ where: { ...scope, replacesAssessmentId: input.activityId }, select: { id: true } }),
    tx.adminNote.findFirst({ where: { id: input.evidenceNoteId, applicationId: input.applicationId }, select: { id: true, note: true } }),
  ]);
  if (!activity || replacement || !note?.note.trim()) throw new Error("Choose an unreplaced cancelled activity and a supporting note on this application.");
  const reason = z.string().trim().min(3).max(1000).parse(input.reason);
  const [existing] = await readScreeningWaivers(tx, scope, [{ kind: input.activityKind, activity }], now);
  if (existing?.status === "WAIVED") {
    if (input.outcome === "APPROVED") return existing.decisionId;
    throw new Error("An active waiver already resolves this activity.");
  }
  const row = await tx.hrRecruitmentScreeningWaiverDecision.create({ data: {
    ...scope, activityKind: input.activityKind, activityId: activity.id, activityVersion: activity.version,
    policyId: policy.id, conditionCode: policy.conditionCode, outcome: input.outcome, actorUserId: input.actorUserId,
    reason, evidenceNoteId: note.id, evidenceDigest: digest(note.note), decidedAt: now, expiresAt: policy.expiresAt,
  } });
  await appendHrAudit(tx, {
    organizationId: input.organizationId, actorUserId: input.actorUserId, entityType: "HrRecruitmentScreeningWaiverDecision",
    entityId: row.id, action: `hr.recruitment.screening.waiver_${row.outcome.toLowerCase()}`,
    newValues: { applicationId: input.applicationId, activityId: activity.id, activityVersion: activity.version, policyId: policy.id },
  });
  return row.id;
}
