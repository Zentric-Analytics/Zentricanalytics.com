import crypto from "node:crypto";
import type { HrVacancyStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { appendHrAudit } from "../audit";
import { enqueueHrEmail } from "../notifications/outbox";
import { nextRecruitmentPublicNumber } from "./public-number";
import { assertVacancyTransition, canPublishVacancy } from "./states";
import { canApproveReviewedVacancy } from "./vacancy-authority";
import { lockPublicationEligibility } from "./publication-lock";
import { findIntakeReviewer, lockIntakeReviewGrant, verifyIntakeReviewer } from "./vacancy-intake";
import { hasCurrentPrimaryAdminAuthority } from "../permissions/primary-admin";


const listInput = z.string().trim().transform((value) => value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean));
const optionalDateInput = z.preprocess(
  (value) => value === "" || value === null ? undefined : value,
  z.coerce.date().optional(),
);

export const vacancyInput = z.object({
  title: z.string().trim().max(160).optional().default(""),
  departmentId: z.string().trim().optional().or(z.literal("")).transform(value => value || undefined),
  jobPositionId: z.string().trim().optional().or(z.literal("")).transform(value => value || undefined),
  responsibleHrUserId: z.preprocess(value => value === "" ? undefined : value, z.string().cuid().optional()),
  hiringManagerId: z.string().cuid().optional().or(z.literal("")).transform((value) => value || undefined),
  employmentType: z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN", "TEMPORARY"]),
  workMode: z.enum(["ONSITE", "HYBRID", "REMOTE"]),
  numberOfOpenings: z.coerce.number().int().min(1).max(1000),
  applicationLimit: z.preprocess(value => value === '' || value === null ? undefined : value, z.coerce.number().int().positive().optional()),
  intakeHrFallbackEnabled: z.preprocess(value => value === 'on' || value === true, z.boolean()).optional(),
  description: z.string().trim().min(50).max(20_000),
  responsibilities: listInput,
  minimumQualifications: listInput,
  preferredQualifications: listInput,
  requiredDocuments: listInput,
  screeningQuestions: listInput,
  locationLabel: z.string().trim().max(160).optional().transform((value) => value || undefined),
  opensAt: optionalDateInput,
  applicationDeadline: optionalDateInput,
  scheduledPublishAt: optionalDateInput,
  salaryMinimum: z.preprocess(value => value === "" || value === null ? undefined : value, z.coerce.number().nonnegative().optional()),
  salaryMaximum: z.preprocess(value => value === "" || value === null ? undefined : value, z.coerce.number().nonnegative().optional()),
  currency: z.string().trim().length(3).transform((value) => value.toUpperCase()).default("NGN"),
  publicSalary: z.coerce.boolean().default(false),
}).superRefine((input, context) => {
  if (Boolean(input.departmentId) !== Boolean(input.jobPositionId)) {
    context.addIssue({ code: "custom", path: [input.jobPositionId ? "departmentId" : "jobPositionId"], message: "Choose both an active department and a job position, or leave both blank for a legacy vacancy." });
  }
  if (!input.title && !input.jobPositionId) context.addIssue({ code: "custom", path: ["title"], message: "Enter a public vacancy title or choose a job position to use as the default." });
  if (input.applicationDeadline && input.opensAt && input.applicationDeadline <= input.opensAt) {
    context.addIssue({ code: "custom", path: ["applicationDeadline"], message: "Application deadline must be after the opening date." });
  }
  if (input.salaryMinimum !== undefined && input.salaryMaximum !== undefined && input.salaryMaximum < input.salaryMinimum) {
    context.addIssue({ code: "custom", path: ["salaryMaximum"], message: "Maximum salary must not be below minimum salary." });
  }
});

type VacancyClient = Prisma.TransactionClient;

export async function createVacancy(
  tx: VacancyClient,
  input: z.infer<typeof vacancyInput> & { organizationId: string; actorUserId: string; actorRole?: string },
) {
  const owner = await tx.hrUser.findFirstOrThrow({ where: {
    id: input.actorUserId, organizationId: input.organizationId, status: "ACTIVE", deletedAt: null,
  } });
  const isPrimaryAdmin = await hasCurrentPrimaryAdminAuthority(tx, input, "vacancy.create");
  if (input.responsibleHrUserId) {
    await tx.hrUser.findFirstOrThrow({ where: {
      id: input.responsibleHrUserId, organizationId: input.organizationId, status: "ACTIVE", deletedAt: null,
      roles: { some: { revokedAt: null, role: { organizationId: input.organizationId, key: { in: ["ADMIN", "HR_ADMIN"] },
        permissions: { some: { permission: { organizationId: input.organizationId, key: "application.review" } } },
      } } },
    } });
  } else if (!isPrimaryAdmin) {
    throw new Error("Assign an eligible HR reviewer, or have the primary administrator create this vacancy without a named assignment.");
  }
  if (input.hiringManagerId) {
    await tx.hrUser.findFirstOrThrow({ where: { id: input.hiringManagerId, organizationId: input.organizationId, status: "ACTIVE" } });
  }
  let placement: { departmentId: string; jobPositionId: string; positionName: string } | null = null;
  if (input.jobPositionId && input.departmentId) {
    const position = await tx.hrJobPosition.findFirst({ where: { id: input.jobPositionId, departmentId: input.departmentId,
      organizationId: input.organizationId, active: true, department: { active: true } }, select: { id: true, departmentId: true, name: true } });
    if (!position) throw new Error("The selected position is inactive or does not belong to the selected department.");
    placement = { departmentId: position.departmentId, jobPositionId: position.id, positionName: position.name };
  }
  const vacancyTitle = input.title || placement?.positionName;
  if (!vacancyTitle) throw new Error("A public vacancy title is required.");
  const vacancyNumber = await nextRecruitmentPublicNumber(tx, "VACANCY");
  const publicSlug = `${vacancyTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")}-${vacancyNumber.toLowerCase()}`;
  const vacancy = await tx.hrVacancy.create({ data: {
    organizationId: input.organizationId, vacancyNumber, publicSlug, title: vacancyTitle,
    departmentId: placement?.departmentId, jobPositionId: placement?.jobPositionId,
    responsibleHrUserId: input.responsibleHrUserId ?? null,
    vacancyOwnerId: owner.id, hiringManagerId: input.hiringManagerId, employmentType: input.employmentType,
    workMode: input.workMode, numberOfOpenings: input.numberOfOpenings, applicationLimit: input.applicationLimit,
    intakeHrFallbackEnabled: input.intakeHrFallbackEnabled, description: input.description,
    responsibilities: input.responsibilities, minimumQualifications: input.minimumQualifications,
    preferredQualifications: input.preferredQualifications, requiredDocuments: input.requiredDocuments,
    screeningQuestions: input.screeningQuestions,
    locationLabel: input.locationLabel, opensAt: input.opensAt,
    applicationDeadline: input.applicationDeadline, scheduledPublishAt: input.scheduledPublishAt,
    salaryMinimum: input.salaryMinimum, salaryMaximum: input.salaryMaximum, currency: input.currency,
    publicSalary: input.publicSalary, createdById: input.actorUserId, updatedById: input.actorUserId,
  } });
  const correlationId = crypto.randomUUID();
  await tx.hrVacancyHistory.create({ data: { vacancyId: vacancy.id, newState: "DRAFT", actorId: input.actorUserId, reason: "Vacancy created", source: "USER", correlationId } });
  await appendHrAudit(tx, {
    organizationId: input.organizationId, actorUserId: input.actorUserId, actorRole: input.actorRole,
    entityType: "HrVacancy", entityId: vacancy.id, action: "hr.recruitment.vacancy.created",
    newValues: { vacancyNumber, title: vacancyTitle, departmentId: placement?.departmentId ?? null,
      jobPositionId: placement?.jobPositionId ?? null, status: "DRAFT" }, reason: "Vacancy created", correlationId,
  });
  return vacancy;
}

export async function transitionVacancy(
  tx: VacancyClient,
  input: { vacancyId: string; organizationId: string; actorUserId: string; actorRole?: string; expectedVersion: number; to: HrVacancyStatus; reason: string; scheduledPublishAt?: Date; source?: "SCHEDULED_JOB"; now?: Date },
) {
  if (input.to === "OPEN" || input.to === "SCHEDULED") {
    await lockPublicationEligibility(tx, input.organizationId, input.vacancyId, input.actorUserId);
  }
  const vacancy = await tx.hrVacancy.findFirstOrThrow({
    where: { id: input.vacancyId, organizationId: input.organizationId },
    include: {
      hiringTeam: true, responsibleHrTeam: true, responsibleHrUser: { include: { roles: { where: { revokedAt: null }, include: { role: true } } } }, vacancyOwner: true,
      approvals: { where: { decision: "APPROVED" } },
    },
  });
  if (vacancy.version !== input.expectedVersion) throw new Error("Vacancy changed since this page loaded. Reload and try again.");
  assertVacancyTransition(vacancy.status, input.to);
  const now = input.now ?? new Date();
  if (input.to === "SCHEDULED" && (!input.scheduledPublishAt || !Number.isFinite(input.scheduledPublishAt.getTime()) || input.scheduledPublishAt <= now)) {
    throw new Error("Choose a future publication date and time.");
  }
  if (input.source === "SCHEDULED_JOB") {
    if (input.to !== "OPEN" || vacancy.status !== "SCHEDULED" || !vacancy.scheduledPublishAt || vacancy.scheduledPublishAt > now) {
      throw new Error("Vacancy is not due for scheduled publication.");
    }
  }
  if (input.to === "APPROVED") {
    const people = await tx.hrUser.findMany({
      where: { id: { in: [vacancy.createdById, input.actorUserId] }, organizationId: input.organizationId, status: "ACTIVE" },
      include: { roles: { where: { revokedAt: null }, include: { role: true } } },
    });
    const creator = people.find((person) => person.id === vacancy.createdById);
    const approver = people.find((person) => person.id === input.actorUserId);
    if (!creator || !approver || !canApproveReviewedVacancy(
      { ...creator, roles: creator.roles.map(({ role }) => role.key) },
      { ...approver, roles: approver.roles.map(({ role }) => role.key) },
    )) throw new Error("This approver is not eligible for the vacancy creator's approval route.");
  }
  if (["OPEN", "SCHEDULED"].includes(input.to)) {
    // Recheck inside the write transaction; the action's earlier authorization
    // may predate a role revocation. Apply equally to manual and worker paths.
    const primaryPublisher = await hasCurrentPrimaryAdminAuthority(tx, input, "vacancy.publish");
    const publisher = primaryPublisher ? { id: input.actorUserId } : await tx.hrUser.findFirst({ where: {
      id: input.actorUserId, organizationId: input.organizationId, status: "ACTIVE",
      roles: { some: { revokedAt: null, role: { organizationId: input.organizationId, permissions: { some: { permission: { organizationId: input.organizationId, key: "vacancy.publish" } } } } } },
    } });
    if (!publisher) throw new Error("The publisher no longer has publication permission.");
    if (vacancy.applicationDeadline && vacancy.applicationDeadline <= (input.to === "SCHEDULED" ? input.scheduledPublishAt! : now)) {
      throw new Error("Publication must occur before the application deadline.");
    }
    const reviewer = await findIntakeReviewer(tx, vacancy, now);
    if (!reviewer) throw new Error("An eligible Stage 1 reviewer is required before publication.");
    if (reviewer.route === 'TEAM') {
      await lockIntakeReviewGrant(tx, vacancy, reviewer.id);
    } else {
      await verifyIntakeReviewer(tx, vacancy, reviewer, now);
    }
    if ((await findIntakeReviewer(tx, vacancy, now))?.id !== reviewer.id) {
      throw new Error("Reviewer eligibility changed. Review the vacancy again before publishing.");
    }
    if (!primaryPublisher && (!vacancy.responsibleHrUser || vacancy.responsibleHrUser.status !== "ACTIVE" || !vacancy.responsibleHrUser.roles.some(({ role }) => ["ADMIN", "HR_ADMIN"].includes(role.key)))) throw new Error("Assign an active responsible HR person before publication.");
    const gate = canPublishVacancy({
      status: vacancy.status, activeHiringTeam: !vacancy.hiringTeamId || vacancy.hiringTeam?.status === "ACTIVE",
      vacancyOwnerId: !vacancy.hiringTeamId && vacancy.responsibleHrUserId ? vacancy.responsibleHrUserId
        : vacancy.vacancyOwner.status === "ACTIVE" ? vacancy.vacancyOwnerId : null,
      responsibleHrTeamId: !vacancy.hiringTeamId ? vacancy.responsibleHrUserId
        : vacancy.responsibleHrTeam?.status === "ACTIVE" ? vacancy.responsibleHrTeamId : null,
      requiredApprovalsComplete: vacancy.approvals.some((approval) => approval.vacancyVersion === vacancy.approvedVersion),
      primaryAdministratorAuthority: primaryPublisher,
    });
    if (!gate.publishable) throw new Error(`Vacancy cannot be published: ${gate.blockers.join(", ")}.`);
    // The direct Stage 1 flow checks vacancy status, capacity and reviewer eligibility.
    // Organization-wide staging intake approval must not block approved publication.
    if (input.to === "OPEN") {
      if (vacancy.opensAt && vacancy.opensAt > now) throw new Error("The application opening date is in the future. Schedule publication for the correct date instead.");
      if ((vacancy.filledOpenings ?? 0) >= vacancy.numberOfOpenings) throw new Error("The vacancy has no unfilled openings.");
    }
  }
  const correlationId = crypto.randomUUID();
  if (input.to === "APPROVED") {
    await tx.hrVacancyApproval.create({ data: { vacancyId: vacancy.id, vacancyVersion: vacancy.version + 1, step: 1, decision: "APPROVED", comments: input.reason, approverId: input.actorUserId } });
  }
  const result = await tx.hrVacancy.updateMany({
    where: { id: vacancy.id, organizationId: input.organizationId, version: input.expectedVersion },
    data: {
      status: input.to, version: { increment: 1 }, updatedById: input.source ? undefined : input.actorUserId,
      scheduledPublishAt: input.to === "SCHEDULED" ? input.scheduledPublishAt : undefined,
      approvedVersion: input.to === "APPROVED" ? vacancy.version + 1 : vacancy.approvedVersion,
      careersVisible: input.to === "OPEN",
      publishedAt: input.to === "OPEN" ? new Date() : vacancy.publishedAt,
      closedAt: ["CLOSED", "FILLED", "CANCELLED"].includes(input.to) ? new Date() : vacancy.closedAt,
    },
  });
  if (result.count !== 1) throw new Error("Vacancy changed concurrently. Reload and try again.");
  await tx.hrVacancyHistory.create({ data: { vacancyId: vacancy.id, previousState: vacancy.status, newState: input.to, actorId: input.source ? null : input.actorUserId, reason: input.reason, source: input.source ?? "USER", correlationId,
    metadata: input.to === "SCHEDULED" ? { scheduledPublishAt: input.scheduledPublishAt!.toISOString() } : undefined } });
  await appendHrAudit(tx, {
    organizationId: input.organizationId, actorUserId: input.source ? undefined : input.actorUserId, actorRole: input.source ? "SYSTEM" : input.actorRole,
    entityType: "HrVacancy", entityId: vacancy.id, action: `hr.recruitment.vacancy.${input.to.toLowerCase()}`,
    previousValues: { status: vacancy.status, version: vacancy.version }, newValues: { status: input.to, version: vacancy.version + 1, scheduledPublishAt: input.scheduledPublishAt?.toISOString(), source: input.source ?? "USER" },
    reason: input.reason, correlationId,
  });
  await enqueueHrEmail(tx, {
    organizationId: input.organizationId, recipient: vacancy.vacancyOwner.email,
    template: `hr-vacancy-${input.to.toLowerCase()}`, subject: `${vacancy.vacancyNumber}: ${input.to.replaceAll("_", " ").toLowerCase()}`,
    payload: { vacancyId: vacancy.id, href: `/hr/admin/vacancies/${vacancy.id}` },
    idempotencyKey: `hr-vacancy-transition:${vacancy.id}:${vacancy.version}:${input.to}`,
  });
  return { ...vacancy, status: input.to, version: vacancy.version + 1 };
}
