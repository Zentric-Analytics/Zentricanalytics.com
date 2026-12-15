import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { EmailSendResult } from "@/lib/email";
import { sha256 } from "@/lib/security";
import { createQueueDispatcher } from "@/lib/hr/notifications/dispatch-engine";
import { hrEmailContent } from "@/lib/hr/notifications/worker";
import { changeInterview, scheduleInterview } from "@/lib/hr/recruitment/interviews";
import { createAssessment, updateAssessment } from "@/lib/hr/recruitment/assessments";
import { loadCandidateInterviews } from "@/lib/hr/recruitment/candidate-interviews";
import { submitCandidateAssessmentResponse } from "@/lib/hr/recruitment/candidate-assessments";
import { prisma } from "@/lib/prisma";
import { stage3InstructionSchema } from "@/lib/hiring";
import { releaseStage3Instructions, saveStage3Draft, stage3DraftSummary } from "@/lib/hr/recruitment/stage3-instructions";
import { approveStage3, recordAdminStage3Action } from "@/lib/workflow";

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
  if (url.hostname !== "127.0.0.1" || (url.pathname !== "/stage3_remediation" && !(url.port === "55439" && (url.pathname === "/zentric_purge_acceptance_final" || url.pathname === "/zentric_final_release_acceptance_20261214")))) throw new Error("Requires the disposable Stage 3 database.");
  const [database] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (database.name !== url.pathname.slice(1)) throw new Error("Unexpected PostgreSQL database.");
});
afterAll(() => prisma.$disconnect());

async function stage3Fixture() {
  const stamp = randomUUID();
  const org = await prisma.hrOrganization.create({ data: { slug: stamp, name: "Synthetic Stage 3 organization" } });
  const organizationId = org.id;
  const owner = await prisma.hrUser.create({ data: { organizationId, email: `owner-${stamp}@example.test`, status: "ACTIVE" } });
  const outsider = await prisma.hrUser.create({ data: { organizationId, email: `outsider-${stamp}@example.test`, status: "ACTIVE" } });
  const role = await prisma.hrRole.create({ data: { organizationId, key: "HR_ADMIN", name: "Synthetic reviewer role" } });
  const permission = await prisma.hrPermission.create({ data: { organizationId, key: "application.review" } });
  await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  await prisma.hrUserRole.create({ data: { userId: owner.id, roleId: role.id } });
  const vacancy = await prisma.hrVacancy.create({ data: {
    organizationId, vacancyNumber: stamp, publicSlug: stamp, title: "Synthetic vacancy",
    responsibleHrUserId: owner.id, vacancyOwnerId: owner.id, createdById: owner.id, updatedById: owner.id,
    employmentType: "FULL_TIME", workMode: "REMOTE", numberOfOpenings: 1, description: "Synthetic recruitment",
    responsibilities: [], minimumQualifications: [], preferredQualifications: [], requiredDocuments: [], screeningQuestions: [],
  } });
  const applicant = await prisma.applicant.create({ data: { organizationId, fullName: "Synthetic", email: `${stamp}@example.test` } });
  const app = await prisma.jobApplication.create({ data: {
    organizationId, vacancyId: vacancy.id, applicantId: applicant.id, applicationId: stamp, roleAppliedFor: "Synthetic role",
    currentStageOrder: 3, status: "Screening", recruitmentStatus: "SHORTLISTED",
    stages: { create: [2, 3, 4].map(stageOrder => ({
      stageOrder, stageKey: "test-stage-" + stageOrder, title: "Synthetic stage", status: ["Approved", "Available", "Locked"][stageOrder - 2],
    })) },
  } });
  const stage = await prisma.hiringStage.findFirstOrThrow({ where: { applicationId: app.id, stageOrder: 3 } });
  const terms = stage3InstructionSchema.parse({ screeningType: "Interview + Assessment", interviewMode: "Online",
    title: "Synthetic Stage 3", instructions: "Synthetic instructions", requiresCandidateResponse: true });
  const scope = { applicationId: app.id, organizationId, actorUserId: owner.id, actorEmail: owner.email };
  const save = (data = terms, expectedDraftRevision = "", expectedRevision = "", actor = scope) =>
    prisma.$transaction(tx => saveStage3Draft(tx, actor, { expectedRevision, expectedDraftRevision }, data));
  const release = (expectedDraftRevision: string, expectedRevision = "", actor = scope) =>
    prisma.$transaction(tx => releaseStage3Instructions(tx, actor, { expectedRevision, expectedDraftRevision }));
  const candidateView = () => prisma.hiringStage.findUniqueOrThrow({ where: { id: stage.id } });
  const readDraft = async () => stage3DraftSummary(await prisma.stage3InstructionDraft.findUniqueOrThrow({ where: { stageId: stage.id } }));
  const denied = { ...scope, actorUserId: outsider.id };
  const notices = () => prisma.hrEmailOutbox.count({ where: { organizationId } });
  const candidateNotices = () => prisma.hrEmailOutbox.findMany({ where: { organizationId, recipient: applicant.email } });
  return { organizationId, app, applicant, stage, scope, terms, save, release, owner, denied, candidateView, readDraft, notices, candidateNotices };
}

it("keeps drafts private, serializes revision checks and preserves reviewed submissions", async () => {
  const { app, stage, terms, save, release, owner, denied, candidateView, readDraft, notices, candidateNotices } = await stage3Fixture();

  await expect(save(terms, "", "", denied)).rejects.toThrow("assigned, eligible HR reviewer");
  await expect(release("")).rejects.toMatchObject({ code: "changed" });
  const first = await save({ ...terms, title: "Unreleased Stage 3" });
  expect(await readDraft()).toEqual(first);
  await expect(approveStage3(app.id, owner.email)).rejects.toThrow("Release the saved Stage 3 draft");
  await expect(recordAdminStage3Action(app.id, "Correction Requested", owner.email)).rejects.toThrow("no published instructions");
  expect((await candidateView()).status).toBe("Available");
  await expect(save()).rejects.toMatchObject({ code: "changed" });
  await expect(release(first.revision, "", denied)).rejects.toThrow("assigned, eligible HR reviewer");
  const edited = await save(terms, first.revision);
  expect(edited.version).toBe(2);
  expect(await readDraft()).toEqual(edited);
  await expect(save(terms, first.revision)).rejects.toMatchObject({ code: "changed" });
  await expect(release(first.revision)).rejects.toMatchObject({ code: "changed" });
  expect(await candidateView()).toEqual(stage);
  expect(await notices()).toBe(0);
  expect(await prisma.emailNotification.count({ where: { applicationId: app.id } })).toBe(0);

  const outcomes = await Promise.allSettled([release(edited.revision), release(edited.revision)]);
  expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "changed" } });
  const released = await candidateView();
  expect(released.metadata).toMatchObject(terms);
  const revision = (released.metadata as { updatedAt: string }).updatedAt;
  expect(await notices()).toBe(1);
  expect(await prisma.stage3InstructionDraft.count({ where: { stageId: stage.id } })).toBe(0);
  await expect(save({ ...terms, title: "Stale update" })).rejects.toMatchObject({ code: "changed" });
  await expect(save(terms, "", revision)).rejects.toMatchObject({ code: "unchanged" });
  expect(await prisma.auditLog.count({ where: { applicationId: app.id, action: "Admin released Stage 3 instructions" } })).toBe(1);

  const changed = await save({ ...terms, requiresUpload: true }, "", revision);
  expect(await candidateView()).toEqual(released);
  expect(await notices()).toBe(1);
  await prisma.stageSubmission.create({ data: { stageId: stage.id, version: 1, status: "Under Review",
    payload: { kind: "assessment-response", response: "Synthetic assessment response" } } });
  await prisma.hiringStage.update({ where: { id: stage.id }, data: { status: "Under Review" } });
  await expect(approveStage3(app.id, owner.email)).rejects.toThrow("required screening response");

  const response = await prisma.stageSubmission.create({ data: { stageId: stage.id, version: 2, status: "Under Review",
    payload: { declarationAccuracy: true, availability: "Synthetic availability" } } });
  await expect(release(changed.revision, revision)).rejects.toMatchObject({ code: "response_exists" });
  expect(await readDraft()).toEqual(changed);
  const updatedDraft = await save({ ...terms, title: "Updated Stage 3" }, changed.revision, revision);
  expect((await candidateView()).metadata).toEqual(released.metadata);
  await expect(release(updatedDraft.revision)).rejects.toMatchObject({ code: "changed" });
  const update = await release(updatedDraft.revision, revision);
  expect(update.operation).toBe("updated");
  expect(update.metadata.releasedAt).toBe(revision);
  expect(update.metadata.updatedAt > revision).toBe(true);
  expect(await notices()).toBe(2);
  expect(await candidateNotices()).toEqual(expect.arrayContaining([
    expect.objectContaining({ template: "stage-2-approved-stage-3-available", idempotencyKey: `stage-3-released:${app.id}` }),
    expect.objectContaining({ template: "stage-3-instructions-available", idempotencyKey: `stage-3-updated:${app.id}:${update.metadata.updatedAt}` }),
  ]));
  await expect(save({ ...terms, requiresUpload: true }, "", update.metadata.updatedAt)).rejects.toMatchObject({ code: "response_exists" });
  expect((await candidateView()).status).toBe("Under Review");
  expect(await prisma.stageSubmission.findUnique({ where: { id: response.id } })).toEqual(response);
  expect((await prisma.jobApplication.findUniqueOrThrow({ where: { id: app.id } })).currentStageOrder).toBe(3);
  await approveStage3(app.id, owner.email);
  expect((await prisma.jobApplication.findUniqueOrThrow({ where: { id: app.id } })).currentStageOrder).toBe(4);
  await expect(release(updatedDraft.revision, update.metadata.updatedAt)).rejects.toMatchObject({ code: "closed" });
  await expect(save(terms, "", update.metadata.updatedAt)).rejects.toMatchObject({ code: "closed" });
});

// The database and queue transitions are real. The only transport in these
// tests is a local stub, scoped to a single synthetic message per test.
function syntheticQueue(result: EmailSendResult) {
  const send = vi.fn(async () => result);
  const dispatcher = createQueueDispatcher({
    client: prisma, send, providerConfigured: () => true,
    policy: () => ({ decision: "ALLOW", reasonCode: "SYNTHETIC_PROVIDER" }),
    render: (template, payload) => hrEmailContent(template, payload, "https://careers.example.test"),
  });
  return { send, process: dispatcher.processItem };
}

it.each(["interview", "assessment"])("keeps an independent shortlisted %s available before Stage 3", async activity => {
  const { app, scope, stage, owner, candidateNotices } = await stage3Fixture();
  await prisma.jobApplication.update({ where: { id: app.id }, data: { currentStageOrder: 2, status: "Under Review" } });
  await prisma.hiringStage.update({ where: { id: stage.id }, data: { status: "Locked" } });
  await prisma.hiringStage.updateMany({ where: { applicationId: app.id, stageOrder: 2 }, data: { status: "Under Review" } });
  const item = activity === "interview"
    ? await prisma.$transaction(tx => scheduleInterview(tx, {
        ...scope, title: "Independent interview", startsAt: new Date("2032-01-02T12:00Z"),
        endsAt: new Date("2032-01-02T13:00Z"), timeZone: "UTC", participantUserIds: [owner.id],
      }))
    : await prisma.$transaction(tx => createAssessment(tx, {
        ...scope, assessmentType: "Independent assessment", instructions: "Answer the question securely.", evaluatorId: owner.id,
      }));
  expect(item.awaitingStage3Release).toBe(false);
  expect(await candidateNotices()).toMatchObject([{ template: activity === "interview" ? "hr-interview-invitation" : "hr-assessment-assigned" }]);
});

it("publishes a prepared interview with one combined email and retains later rescheduling, cancellation and invitation notices", async () => {
  const { scope, app, owner, applicant, save, release, terms, candidateNotices } = await stage3Fixture();
  const { organizationId } = scope;
  const schedule = (replacesInterviewId?: string) => prisma.$transaction(tx => scheduleInterview(tx, {
    ...scope, title: "Synthetic interview", startsAt: new Date("2032-01-02T12:00Z"), endsAt: new Date("2032-01-02T13:00Z"),
    timeZone: "UTC", participantUserIds: [owner.id], replacesInterviewId,
  }));
  const interview = await schedule();
  expect(interview.awaitingStage3Release).toBe(true);
  const change = (action: "RESCHEDULE" | "CANCEL", expectedVersion: number) => prisma.$transaction(tx => changeInterview(tx, {
    ...scope, interviewId: interview.id, action, expectedVersion, reason: "Synthetic scheduling change",
    startsAt: new Date("2032-01-03T12:00Z"), endsAt: new Date("2032-01-03T13:00Z"),
  }));
  await change("RESCHEDULE", 1);
  expect(await candidateNotices()).toHaveLength(0);
  expect(await loadCandidateInterviews(prisma, app)).toEqual([]);
  expect(await prisma.hrEmailOutbox.count({ where: { organizationId, recipient: owner.email, template: "hr-interview-invitation" } })).toBe(1);
  const draft = await save({ ...terms, screeningType: "Interview" });
  const published = await release(draft.revision);
  expect(await loadCandidateInterviews(prisma, app)).toMatchObject([{ id: interview.id, startsAt: new Date("2032-01-03T12:00Z") }]);
  const notices = await candidateNotices();
  expect(notices).toHaveLength(1);
  const [notice] = notices;
  expect(notice).toMatchObject({ recipient: applicant.email, template: "stage-2-approved-stage-3-available",
    subject: "Application Update — Stage 2 Approved and Stage 3 Available",
    payload: { applicationId: app.id, revision: published.metadata.updatedAt, initial: true } });
  expect(JSON.stringify(notice.payload)).not.toContain("Synthetic");
  const queue = syntheticQueue({ provider: "resend", status: "sent", invoked: true, providerMessageId: "synthetic_accepted" });
  expect((await queue.process(notice.id, organizationId)).delivered).toBe(1);
  await queue.process(notice.id, organizationId);
  expect(queue.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    to: applicant.email, body: expect.stringContaining("Stage 2 submission has been approved"),
    html: expect.stringContaining("Zentric Analytics Careers"),
  }), expect.any(Boolean));
  await change("RESCHEDULE", 2);
  await change("CANCEL", 3);
  expect((await schedule(interview.id)).awaitingStage3Release).toBe(false);
  expect((await candidateNotices()).map(row => row.template).sort()).toEqual([
    "hr-interview-cancelled", "hr-interview-invitation", "hr-interview-rescheduled", "stage-2-approved-stage-3-available",
  ]);
});

it("holds private assessment actions until release and keeps instructions accessible after uncertain email delivery", async () => {
  const { scope, owner, save, release, terms, candidateNotices, candidateView } = await stage3Fixture();
  const { organizationId, applicationId } = scope;
  const create = (replacesAssessmentId?: string) => prisma.$transaction(tx => createAssessment(tx, {
    ...scope, assessmentType: "Synthetic assessment", instructions: "Answer the question securely.",
    evaluatorId: owner.id, replacesAssessmentId,
  }));
  const cancelled = await create();
  await prisma.$transaction(tx => updateAssessment(tx, { ...scope, assessmentId: cancelled.id, expectedVersion: 1, to: "CANCELLED" }));
  const assessment = await create(cancelled.id);
  expect(await candidateNotices()).toHaveLength(0);
  expect(await prisma.hrEmailOutbox.count({ where: { organizationId, recipient: owner.email, template: "hr-assessment-assigned" } })).toBe(2);

  const session = randomUUID(), expiresAt = new Date(Date.now() + 60_000);
  await prisma.applicationAccessCode.create({ data: {
    applicationId, codeHash: sha256(randomUUID()), expiresAt, verifiedSessionTokenHash: sha256(session), sessionExpiresAt: expiresAt,
  } });
  const respond = () => prisma.$transaction(tx => submitCandidateAssessmentResponse(tx, {
    session, assessmentId: assessment.id, expectedVersion: 1, response: "Synthetic candidate response",
  }), { isolationLevel: "Serializable" });
  await expect(respond()).rejects.toThrow("no longer open");
  const draft = await save({ ...terms, screeningType: "Assessment" });
  await release(draft.revision);
  const [notice] = await candidateNotices();
  expect(notice.template).toBe("stage-2-approved-stage-3-available");
  const queue = syntheticQueue({ provider: "resend", invoked: true, status: "uncertain" });
  expect((await queue.process(notice.id, organizationId)).held).toBe(1);
  await queue.process(notice.id, organizationId);
  expect(queue.send).toHaveBeenCalledTimes(1);
  expect(await candidateNotices()).toMatchObject([{ status: "HELD", attemptCount: 1, holdReason: "PROVIDER_OUTCOME_UNCERTAIN" }]);
  expect((await candidateView()).metadata).toMatchObject({ title: terms.title });
  expect(await prisma.hrAssessment.findMany({ where: { organizationId, applicationId, awaitingStage3Release: false } }))
    .toMatchObject([{ id: assessment.id }]);
  await expect(respond()).resolves.toEqual(expect.any(String));
  await expect(respond()).rejects.toThrow("already");
  const subsequent = await create();
  await prisma.$transaction(tx => updateAssessment(tx, { ...scope, assessmentId: subsequent.id, expectedVersion: 1, to: "CANCELLED" }));
  expect((await candidateNotices()).map(row => row.template).sort()).toEqual([
    "hr-assessment-assigned", "hr-assessment-cancelled", "stage-2-approved-stage-3-available",
  ]);
});

it.each(["sent", "dispatching", "uncertain"])("keeps a legacy %s approval and announces only new screening instructions", async status => {
  const { scope, applicant, terms, save, release, candidateNotices } = await stage3Fixture();
  const history = await prisma.emailNotification.create({ data: {
    applicationId: scope.applicationId, toEmail: applicant.email, status, template: "stage-3-unlocked", subject: "Legacy notice",
  } });
  const draft = await save({ ...terms, screeningType: "Screening" });
  await release(draft.revision);
  expect(await candidateNotices()).toMatchObject([{ template: "stage-3-instructions-available" }]);
  expect(await prisma.emailNotification.findUnique({ where: { id: history.id } })).toEqual(history);
});

it("holds a superseded release notice without a provider attempt after the application closes", async () => {
  const { scope, save, release, candidateNotices, terms, candidateView } = await stage3Fixture();
  const draft = await save(terms);
  await release(draft.revision);
  const [notice] = await candidateNotices();
  await prisma.jobApplication.update({ where: { id: scope.applicationId }, data: { status: "Withdrawn", recruitmentStatus: "WITHDRAWN" } });
  const queue = syntheticQueue({ provider: "resend", invoked: true, status: "sent", providerMessageId: "not_invoked" });
  expect((await queue.process(notice.id, scope.organizationId)).held).toBe(1);
  expect(queue.send).not.toHaveBeenCalled();
  expect(await candidateNotices()).toMatchObject([{ status: "HELD", attemptCount: 0 }]);
  expect((await candidateView()).metadata).toMatchObject(terms);
});
