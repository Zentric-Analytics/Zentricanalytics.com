import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { createAssessment } from "@/lib/hr/recruitment/assessments";
import { scheduleInterview } from "@/lib/hr/recruitment/interviews";
import { recordScreeningWaiver, readScreeningWaivers } from "@/lib/hr/recruitment/screening-waivers";
import { reconcileScreeningProgress, requireCurrentScreeningResolution, screeningProgress } from "@/lib/hr/recruitment/screening-progress";
import { changeOfferAmendment, decideOfferAmendment, draftOfferAmendment, requireNoIssuedOfferAmendment } from "@/lib/hr/recruitment/offer-amendments";
import { withOfferAcceptanceRetry } from "@/lib/hr/recruitment/acceptance-retry";
import { requestRecruitmentException } from "@/lib/hr/recruitment/recruitment-exceptions";
import { requireAgreementOffer, requireSignedAgreementRevision } from "@/lib/hr/recruitment/agreement-revisions";
import { readReleaseMigrations } from "../../scripts/hr-migration-ledger.mjs";

const transaction = <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(run, { isolationLevel: "Serializable" });

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://missing/missing");
  expect([process.env.APP_ENV, url.hostname, url.port, url.pathname, url.username]).toEqual([
    "test", "127.0.0.1", "55448", "/zentric_m2_acceptance", "zentric_m2_app",
  ]);
  const [identity] = await prisma.$queryRaw<Array<{ name: string; address: string; port: number; role: string; cluster: string; migrations: number }>>`
    SELECT current_database() AS name, host(inet_server_addr()) AS address, inet_server_port() AS port, current_user AS role, current_setting('cluster_name') AS cluster,
      (SELECT count(*)::int FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS migrations`;
  expect(identity).toEqual({ name: "zentric_m2_acceptance", address: "127.0.0.1", port: 55448, role: "zentric_m2_app", cluster: "", migrations: (await readReleaseMigrations()).length });
});
afterAll(() => prisma.$disconnect());

async function fixture() {
  const synthetic = randomUUID();
  const at = new Date();
  const effectiveFrom = new Date(at.getTime() - 60_000);
  const expiresAt = new Date(at.getTime() + 86_400_000);
  const organization = await prisma.hrOrganization.create({ data: { slug: `m2-exceptions-${synthetic}`, name: "Mission 2 test-only exception fixtures" } });
  const organizationId = organization.id;
  const owner = await prisma.hrUser.create({ data: {
    organizationId, email: `owner-${synthetic}@example.invalid`, status: "ACTIVE", mfaEnabled: true, mfaSecretEncrypted: "test-fixture-mfa-present",
  } });
  const hr = await prisma.hrUser.create({ data: {
    organizationId, email: `hr-${synthetic}@example.invalid`, status: "ACTIVE", mfaEnabled: true, mfaSecretEncrypted: "test-fixture-mfa-present",
  } });
  await prisma.hrFinalHiringOwner.create({ data: { organizationId, userId: owner.id } });
  for (const [user, key] of [[owner, "ADMIN"], [hr, "HR_ADMIN"]] as const) {
    const role = await prisma.hrRole.create({ data: { organizationId, key, name: `Test-only ${key}` } });
    await prisma.hrUserRole.create({ data: { userId: user.id, roleId: role.id } });
    for (const permissionKey of ["application.review", "offer.create", "offer.submit", "offer.approve", "offer.issue"]) {
      const permission = await prisma.hrPermission.upsert({ where: { organizationId_key: { organizationId, key: permissionKey } },
        create: { organizationId, key: permissionKey }, update: {} });
      await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    }
  }
  const legalEntity = await prisma.hrLegalEntity.create({ data: {
    organizationId, code: "M2-TEST", name: "Test-only entity", timezone: "UTC", countryCode: "US", defaultCurrency: "USD", effectiveFrom,
  } });
  const site = await prisma.hrLocation.create({ data: {
    organizationId, legalEntityId: legalEntity.id, code: "M2", name: "Fictional worksite", timezone: "UTC",
    countryCode: "US", locationType: "VIRTUAL", effectiveFrom,
  } });
  const department = await prisma.hrDepartment.create({ data: { organizationId, code: "M2", name: "Test-only department" } });
  const position = await prisma.hrPosition.create({ data: { organizationId, departmentId: department.id, title: "Fictional position", code: "M2" } });
  const team = await prisma.hrHiringTeam.create({ data: { organizationId, name: "Test-only hiring team", createdById: owner.id } });
  await prisma.hrHiringTeamMember.create({ data: { hiringTeamId: team.id, userId: hr.id, addedById: owner.id, effectiveFrom } });
  const vacancy = await prisma.hrVacancy.create({ data: {
    organizationId, departmentId: department.id, vacancyNumber: `M2-V-${synthetic}`, publicSlug: `m2-v-${synthetic}`, title: "Fictional opening",
    hiringTeamId: team.id, vacancyOwnerId: owner.id, responsibleHrTeamId: team.id, responsibleHrUserId: hr.id,
    legalEntityId: legalEntity.id, locationId: site.id, employmentType: "FULL_TIME", workMode: "REMOTE", numberOfOpenings: 1,
    description: "Synthetic test", responsibilities: [], minimumQualifications: [], preferredQualifications: [], requiredDocuments: [], screeningQuestions: [],
    createdById: owner.id, updatedById: owner.id, status: "OPEN", publishedAt: at,
  } });
  const applicant = await prisma.applicant.create({ data: { organizationId, fullName: "Fictional Applicant", email: `candidate-${synthetic}@example.invalid` } });
  const app = await prisma.jobApplication.create({ data: {
    organizationId, vacancyId: vacancy.id, applicationId: `M2-CASE-${synthetic}`, applicantId: applicant.id, roleAppliedFor: vacancy.title,
    status: "Screening", recruitmentStatus: "ASSESSMENT_REPLACEMENT_REQUIRED", currentStageOrder: 3,
  } });
  return { organizationId, applicationId: app.id, owner, hr, applicant, department, legalEntity, site, vacancy, team, position, at, expiresAt, effectiveFrom };
}

it("holds a cancelled assessment until a current scoped waiver or an ordinary replacement resolves it", async () => {
  const { organizationId, applicationId, owner, hr, expiresAt, effectiveFrom, at } = await fixture();
  const scope = { organizationId, applicationId };
  const cancelled = await prisma.hrAssessment.create({ data: {
    ...scope, assessmentType: "TEST_ONLY", instructions: "Fictional instructions", createdById: hr.id, status: "CANCELLED",
  } });
  const note = await prisma.adminNote.create({ data: { applicationId, adminEmail: owner.email, note: "Test-only supporting evidence. No real data." } });
  const policy = await prisma.hrRecruitmentScreeningWaiverPolicy.create({ data: {
    organizationId, activityKind: "ASSESSMENT", conditionCode: "TEST_ONLY_APPROVED_EXCEPTION", ownerUserId: owner.id, ownerRevision: 1,
    approvalReference: "SYNTHETIC_COMPLETE_WORKFLOW_ONLY", effectiveFrom, expiresAt,
  } });
  const base = { ...scope, activityKind: "ASSESSMENT" as const, activityId: cancelled.id, expectedVersion: cancelled.version,
    policyId: policy.id, reason: "Test-only waiver review", evidenceNoteId: note.id };
  await expect(requireCurrentScreeningResolution(prisma, scope)).rejects.toThrow("outstanding screening");
  await expect(transaction(tx => recordScreeningWaiver(tx, { ...base, actorUserId: hr.id, outcome: "APPROVED" }, at))).rejects.toThrow("assigned decision maker");
  await transaction(tx => recordScreeningWaiver(tx, { ...base, actorUserId: owner.id, outcome: "REJECTED" }, at));
  expect((await screeningProgress(prisma, scope)).waivers[0]?.status).toBe("REJECTED");
  const waiver = await transaction(async tx => {
    const saved = await recordScreeningWaiver(tx, { ...base, actorUserId: owner.id, outcome: "APPROVED" }, new Date(at.getTime() + 1));
    await reconcileScreeningProgress(tx, scope);
    return saved;
  });
  expect(await requireCurrentScreeningResolution(prisma, scope)).toEqual([waiver]);
  expect((await prisma.hrAssessment.findUniqueOrThrow({ where: { id: cancelled.id } })).status).toBe("CANCELLED");
  expect((await prisma.jobApplication.findUniqueOrThrow({ where: { id: applicationId } })).recruitmentStatus).toBe("SCREENING_WAIVED");
  expect((await readScreeningWaivers(prisma, scope, [{ kind: "ASSESSMENT", activity: cancelled }], expiresAt))[0]?.status).toBe("EXPIRED");
  await prisma.hrRecruitmentScreeningWaiverPolicy.update({ where: { id: policy.id }, data: { revokedAt: new Date() } });
  await expect(requireCurrentScreeningResolution(prisma, scope)).rejects.toThrow("outstanding screening");
  const replacement = await transaction(tx => createAssessment(tx, {
    ...scope, actorUserId: hr.id, evaluatorId: hr.id, replacesAssessmentId: cancelled.id, assessmentType: "TEST_ONLY",
    instructions: "Normal replacement for the fictional assessment",
  }));
  expect(replacement.replacesAssessmentId).toBe(cancelled.id);
  expect((await screeningProgress(prisma, scope)).assessmentPending).toBe(true);
  await expect(requireCurrentScreeningResolution(prisma, scope)).rejects.toThrow("outstanding screening");
});

it("keeps cancelled interview feedback and distinguishes a waiver from completion and replacement", async () => {
  const { organizationId, applicationId, owner, hr, expiresAt, effectiveFrom, at } = await fixture();
  const scope = { organizationId, applicationId };
  const interview = await prisma.hrInterview.create({ data: {
    ...scope, title: "Fictional cancelled interview", createdById: hr.id, status: "CANCELLED", startsAt: effectiveFrom,
    endsAt: at, timeZone: "UTC", feedback: { create: { interviewerId: hr.id, scores: {}, comments: "Test-only preserved feedback" } },
  } });
  const note = await prisma.adminNote.create({ data: { applicationId, adminEmail: owner.email, note: "Test-only interview waiver evidence." } });
  const policy = await prisma.hrRecruitmentScreeningWaiverPolicy.create({ data: {
    organizationId, activityKind: "INTERVIEW", conditionCode: "TEST_ONLY_INTERVIEW", ownerUserId: owner.id, ownerRevision: 1,
    approvalReference: "SYNTHETIC_COMPLETE_WORKFLOW_ONLY", effectiveFrom, expiresAt,
  } });
  const waiverId = await transaction(tx => recordScreeningWaiver(tx, {
    ...scope, actorUserId: owner.id, activityKind: "INTERVIEW", activityId: interview.id, expectedVersion: interview.version,
    policyId: policy.id, outcome: "APPROVED", reason: "Test-only exact interview waiver", evidenceNoteId: note.id,
  }, at));
  expect(await requireCurrentScreeningResolution(prisma, scope)).toEqual([waiverId]);
  expect((await screeningProgress(prisma, scope)).interviewCompleted).toBe(false);
  await prisma.hrRecruitmentScreeningWaiverPolicy.update({ where: { id: policy.id }, data: { revokedAt: new Date() } });
  const replacement = await transaction(tx => scheduleInterview(tx, {
    ...scope, actorUserId: hr.id, title: "Fictional replacement interview", replacesInterviewId: interview.id,
    startsAt: new Date(at.getTime() + 60 * 60_000), endsAt: new Date(at.getTime() + 2 * 60 * 60_000),
    timeZone: "UTC", participantUserIds: [hr.id],
  }));
  expect(replacement.replacesInterviewId).toBe(interview.id);
  const cancelled = await prisma.hrInterview.findUniqueOrThrow({ where: { id: interview.id }, include: { feedback: true } });
  expect(cancelled.status).toBe("CANCELLED");
  expect(cancelled.feedback[0]?.comments).toBe("Test-only preserved feedback");
  const progress = await screeningProgress(prisma, scope);
  expect([progress.interviewPending, progress.interviewCompleted]).toEqual([true, false]);
  await expect(requireCurrentScreeningResolution(prisma, scope)).rejects.toThrow("outstanding screening");
});

it("leaves the accepted contract unchanged on decline and amends only once under competing acceptance for the same case", async () => {
  const { organizationId, applicationId, applicant, owner, hr, site, position, department, legalEntity, team, effectiveFrom, expiresAt, at } = await fixture();
  const scope = { organizationId, applicationId };
  await prisma.jobApplication.update({ where: { id: applicationId }, data: { status: "Final Review", recruitmentStatus: "OFFER_ACCEPTED", currentStageOrder: 8 } });
  const timing = await prisma.hrEmploymentStartPolicy.create({ data: { organizationId, worksiteId: site.id, timezone: "UTC",
    revision: 1, dateOnlyLocalTime: "08:00", scheduledGraceMinutes: 15, lateMode: "RUN_WHEN_READY",
    effectiveFrom, approvedAt: effectiveFrom, approvedById: owner.id, approvalReference: "TEST_ONLY_TIME_POLICY" } });
  const offer = await prisma.hrRecruitmentOffer.create({ data: { ...scope, status: "ACCEPTED", createdById: hr.id, updatedById: owner.id } });
  const base = await prisma.hrRecruitmentOfferVersion.create({ data: {
    offerId: offer.id, version: 1, positionId: position.id, positionTitle: position.title, legalEntityId: legalEntity.id, departmentId: department.id,
    employmentType: "FULL_TIME", salary: 1000, currency: "USD", payFrequency: "MONTHLY", allowances: {}, benefits: {},
    workMode: "REMOTE", startDate: new Date("2026-12-08T08:00:00.000Z"), startKind: "DATE_ONLY", startLocalDate: "2026-12-08",
    startTimezone: "UTC", startWorksiteId: site.id, startPolicyId: timing.id, startLateMode: "RUN_WHEN_READY", startGraceMinutes: 15,
    contractType: "PERMANENT", expiresAt, terms: { text: "Fictional accepted terms." }, createdById: hr.id,
  } });
  await prisma.hrRecruitmentOffer.update({ where: { id: offer.id }, data: { activeVersionId: base.id, acceptedVersionId: base.id } });
  await prisma.hrRecruitmentOfferApproval.create({ data: { offerId: offer.id, offerVersionId: base.id, step: 1, decision: "APPROVED", approverId: owner.id } });
  const originalAcceptance = await prisma.hrRecruitmentOfferAcceptance.create({ data: { offerId: offer.id, offerVersionId: base.id, applicantId: applicant.id, method: "TEST_ONLY_HISTORY" } });
  if (!base.startDate) throw new Error("Synthetic governed example requires a start instant.");
  await prisma.offer.create({ data: { applicationId, roleOffered: base.positionTitle, status: "Accepted", salary: "1000 USD",
    workMode: "REMOTE", startDate: base.startDate, specialConditions: `Governed offer version: ${base.id}` } });
  const handover = await prisma.hrRecruitmentHandover.create({ data: { ...scope, status: "APPROVED", offerAcceptanceId: originalAcceptance.id, assignedHrTeamId: team.id, ownerUserId: hr.id } });
  const agreement = await prisma.employmentAgreement.create({ data: { applicationId, status: "Approved", agreementText: "Fictional earlier agreement", roleSchedule: {} } });
  const revision = await prisma.employmentAgreementRevision.create({ data: { agreementId: agreement.id, acceptedOfferVersionId: base.id, version: 1,
    title: "Fictional earlier agreement", agreementText: "Fictional earlier agreement", roleSchedule: {}, contentDigest: "test-only-origin", releasedByUserId: hr.id } });
  await prisma.employmentAgreement.update({ where: { id: agreement.id }, data: { activeRevisionId: revision.id } });
  await prisma.hiringStage.createMany({ data: [5, 6, 7, 8].map(stageOrder => ({
    applicationId, stageOrder, stageKey: `test-m2-stage-${stageOrder}`, title: `Fictional stage ${stageOrder}`, status: stageOrder === 8 ? "Available" : "Approved",
  })) });
  const priorStage = await prisma.hiringStage.findFirstOrThrow({ where: { applicationId, stageOrder: 5 } });
  const historicalSubmission = await prisma.stageSubmission.create({ data: { stageId: priorStage.id, version: 1, payload: {}, status: "Approved",
    agreementRevisionId: revision.id, signature: { create: { typedName: "Fictional Applicant", confirmed: true } } } });
  const draft = (baseOfferVersionId = base.id, workMode = "HYBRID") => transaction(tx => draftOfferAmendment(tx, {
    ...scope, actorUserId: hr.id, baseOfferVersionId, change: { category: "WORK_MODE", workMode },
    candidateSummary: "Fictional proposed work arrangement", internalReason: "TEST_ONLY_NOT_CANDIDATE_TEXT", expiresAt,
  }, at));
  await expect(draft()).rejects.toThrow("owner-approved policy");
  await prisma.hrRecruitmentOfferAmendmentPolicy.create({ data: { organizationId, category: "WORK_MODE", permittedAuthorId: hr.id, permittedReviewerId: owner.id,
    ownerUserId: owner.id, ownerRevision: 1, approvalReference: "TEST_ONLY_CHANGE_POLICY", effectiveFrom, expiresAt } });
  async function issue(baseOfferVersionId?: string, workMode?: string) {
    const proposal = await draft(baseOfferVersionId, workMode);
    const action = (operation: "SUBMIT" | "APPROVE" | "ISSUE", actorUserId: string, expectedVersion: number) =>
      transaction(tx => changeOfferAmendment(tx, { ...scope, amendmentId: proposal.id, operation, actorUserId, expectedVersion }, at));
    await action("SUBMIT", hr.id, 1);
    await expect(action("APPROVE", hr.id, 2)).rejects.toThrow("independent");
    await action("APPROVE", owner.id, 2);
    await action("ISSUE", hr.id, 3);
    return proposal;
  }
  const first = await issue();
  await expect(transaction(tx => requireNoIssuedOfferAmendment(tx, scope, at))).rejects.toThrow("applicant's decision");
  const firstInput = { ...scope, applicantId: applicant.id, amendmentId: first.id, proposedOfferVersionId: first.proposedOfferVersionId, expectedVersion: 4 };
  await expect(transaction(tx => decideOfferAmendment(tx, { ...firstInput, decision: "ACCEPT" }, expiresAt))).rejects.toThrow("amendment expired");
  expect(await transaction(tx => decideOfferAmendment(tx, { ...firstInput, decision: "DECLINE" }, at))).toBe("DECLINED");
  expect((await prisma.hrRecruitmentOffer.findUniqueOrThrow({ where: { id: offer.id } })).acceptedVersionId).toBe(base.id);
  expect((await prisma.employmentAgreement.findUniqueOrThrow({ where: { applicationId } })).activeRevisionId).toBe(revision.id);
  const second = await issue();
  expect(await prisma.hrRecruitmentOfferDelivery.count({ where: { offerId: offer.id, offerVersionId: second.proposedOfferVersionId, status: "QUEUED" } })).toBe(1);
  expect(await prisma.hrEmailOutbox.count({ where: { organizationId, idempotencyKey: `offer-amendment-issued:${second.id}` } })).toBe(1);
  const input = { ...firstInput, amendmentId: second.id, proposedOfferVersionId: second.proposedOfferVersionId, decision: "ACCEPT" as const };
  await expect(transaction(tx => decideOfferAmendment(tx, { ...input, applicantId: owner.id }, at))).rejects.toThrow("unavailable");
  await expect(transaction(tx => decideOfferAmendment(tx, { ...input, expectedVersion: 3 }, at))).rejects.toThrow("amendment changed");
  const accept = () => withOfferAcceptanceRetry(() => transaction(tx => decideOfferAmendment(tx, input, at)));
  expect(await Promise.all([accept(), accept()])).toEqual(["ACCEPTED", "ACCEPTED"]);
  const accepted = await prisma.hrRecruitmentOffer.findUniqueOrThrow({ where: { id: offer.id }, include: { acceptances: true } });
  expect(accepted.acceptedVersionId).toBe(second.proposedOfferVersionId);
  expect(accepted.acceptances.map(response => response.offerVersionId).sort()).toEqual([base.id, second.proposedOfferVersionId].sort());
  const updated = await prisma.hrRecruitmentHandover.findUniqueOrThrow({ where: { id: handover.id }, include: { offerAcceptance: true } });
  expect(updated.offerAcceptance.offerVersionId).toBe(second.proposedOfferVersionId);
  expect(await prisma.hrRecruitmentHandover.count({ where: scope })).toBe(1);
  expect(await prisma.hrEmployee.count({ where: { recruitmentApplicationId: applicationId } })).toBe(0);
  expect((await prisma.employmentAgreement.findUniqueOrThrow({ where: { applicationId } })).activeRevisionId).toBeNull();
  expect((await prisma.stageSubmission.findUniqueOrThrow({ where: { id: historicalSubmission.id }, include: { signature: true } })).signature?.confirmed).toBe(true);
  await expect(requireAgreementOffer(prisma, scope)).resolves.toMatchObject({ id: second.proposedOfferVersionId });
  await expect(requireSignedAgreementRevision(prisma, { ...scope, offerVersionId: second.proposedOfferVersionId })).rejects.toThrow("exact signed agreement revision");
  expect((await prisma.jobApplication.findUniqueOrThrow({ where: { id: applicationId } })).currentStageOrder).toBe(5);
  expect(await prisma.hrEmailOutbox.count({ where: { organizationId, idempotencyKey: `offer-amendment-decision:${second.id}` } })).toBe(1);

  const third = await issue(second.proposedOfferVersionId, "REMOTE");
  const identityPolicy = await prisma.hrCandidateIntakePolicy.create({ data: {
    organizationId, version: 1, identityMode: "SYNTHETIC_PRIOR_PROOF", activeApplicationMode: "ONE_ACTIVE_PER_VACANCY",
    approvedByUserId: owner.id, ownerRevision: 1, approvedAt: at, effectiveFrom,
  } });
  const identity = await prisma.hrCandidateIdentity.create({ data: {
    organizationId, applicantId: applicant.id, policyId: identityPolicy.id, proofReference: "TEST_ONLY_IDENTITY_PROOF",
    proofedByUserId: owner.id, provedAt: at,
  } });
  const caseWithIdentity = await prisma.jobApplication.update({ where: { id: applicationId }, data: { candidateIdentityId: identity.id } });
  const held = await transaction(tx => requestRecruitmentException(tx, {
    ...scope, requestedCaseVersion: caseWithIdentity.version, kind: "CONTRACT_WITHDRAWAL_REVIEW",
  }));
  expect(held.status).toBe("HELD_FOR_CONTRACT_REVIEW");
  await expect(draft(second.proposedOfferVersionId, "ONSITE")).rejects.toThrow("contract withdrawal request");
  await expect(transaction(tx => decideOfferAmendment(tx, {
    ...input, amendmentId: third.id, proposedOfferVersionId: third.proposedOfferVersionId,
  }, at))).rejects.toThrow("contract withdrawal request");
  expect((await prisma.hrRecruitmentOffer.findUniqueOrThrow({ where: { id: offer.id } })).acceptedVersionId).toBe(second.proposedOfferVersionId);
});
