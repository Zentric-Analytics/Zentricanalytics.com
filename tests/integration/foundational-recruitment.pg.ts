import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { requireAgreementOffer } from "@/lib/hr/recruitment/agreement-revisions";
import { contractualStartReached } from "@/lib/hr/recruitment/employment-start";
import { acceptOffer, approveOffer, createOffer, issueOffer, submitOfferForApproval } from "@/lib/hr/recruitment/offers";
import { assertRecruitmentStageAccess } from "@/lib/hr/recruitment/stage-access";
import { createVacancy, transitionVacancy, vacancyInput } from "@/lib/hr/recruitment/vacancies";
import { requireVacancyIntake } from "@/lib/hr/recruitment/vacancy-intake";

const run = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) =>
  prisma.$transaction(work, { isolationLevel: "Serializable" });

beforeAll(async () => {
  const target = new URL(process.env.DATABASE_URL ?? "postgresql://missing/missing");
  expect([process.env.APP_ENV, target.hostname]).toEqual(["test", "127.0.0.1"]);
  expect(["55451:/zentric_removal_acceptance", "55439:/zentric_purge_acceptance_final", "55439:/zentric_final_release_acceptance_20261214"]).toContain(`${target.port}:${target.pathname}`);
  const [identity] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  expect(identity.name).toBe(target.pathname.slice(1));
});
afterAll(() => prisma.$disconnect());

it("runs named-reviewer vacancy publishing, offer issuance and exact candidate acceptance without enterprise records", async () => {
  const ref = randomUUID();
  const org = await prisma.hrOrganization.create({ data: { name: "Synthetic employer", slug: "foundation-" + ref } });
  const organizationId = org.id;
  const role = await prisma.hrRole.create({ data: { organizationId, key: "ADMIN", name: "Synthetic administrator" } });
  for (const key of ["vacancy.publish", "application.review", "offer.create", "offer.submit", "offer.approve", "offer.issue"]) {
    const permission = await prisma.hrPermission.create({ data: { organizationId, key } });
    await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  }
  const addUser = (label: string, isPrimaryAdmin = false) => prisma.hrUser.create({ data: {
    organizationId, email: `${label}-${ref}@example.invalid`, status: "ACTIVE", isPrimaryAdmin,
  } });
  const [reviewer, publisher, outsider] = await Promise.all([addUser("reviewer"), addUser("publisher", true), addUser("outsider")]);
  for (const user of [reviewer, publisher]) await prisma.hrUserRole.create({ data: { roleId: role.id, userId: user.id } });

  const department = await prisma.hrDepartment.create({ data: { organizationId, name: "Software Engineering", normalizedName: "software engineering" } });
  const position = await prisma.hrJobPosition.create({ data: { organizationId, departmentId: department.id, name: "Software Engineer", normalizedName: "software engineer" } });
  const alternateDepartment = await prisma.hrDepartment.create({ data: { organizationId, name: "Product Design", normalizedName: "product design" } });
  const alternatePosition = await prisma.hrJobPosition.create({ data: { organizationId, departmentId: alternateDepartment.id, name: "Product Designer", normalizedName: "product designer" } });
  const reason = "Synthetic permission and evidence test";
  const draft = await run(tx => createVacancy(tx, {
    ...vacancyInput.parse({
      title: "Junior Software Engineer", departmentId: department.id, jobPositionId: position.id, responsibleHrUserId: reviewer.id,
      employmentType: "FULL_TIME", workMode: "REMOTE", numberOfOpenings: 1,
      description: "Synthetic opening to verify the actual PostgreSQL transactional recruitment operations.",
      responsibilities: "", minimumQualifications: "", preferredQualifications: "", requiredDocuments: "", screeningQuestions: "",
    }), organizationId, actorUserId: reviewer.id,
  }));
  expect(draft).toMatchObject({ title: "Junior Software Engineer", departmentId: department.id, jobPositionId: position.id,
    hiringTeamId: null, responsibleHrTeamId: null, responsibleHrUserId: reviewer.id });
  const positionDefaultedVacancy = await run(tx => createVacancy(tx, {
    ...vacancyInput.parse({ title: "", departmentId: department.id, jobPositionId: position.id, responsibleHrUserId: reviewer.id,
      employmentType: "FULL_TIME", workMode: "REMOTE", numberOfOpenings: 1,
      description: "Another synthetic opening verifies that a reusable position can serve multiple vacancies.",
      responsibilities: "", minimumQualifications: "", preferredQualifications: "", requiredDocuments: "", screeningQuestions: "" }),
    organizationId, actorUserId: reviewer.id,
  }));
  expect(positionDefaultedVacancy).toMatchObject({ title: position.name, departmentId: department.id, jobPositionId: position.id });
  await expect(run(tx => createVacancy(tx, { ...vacancyInput.parse({ title: "Mismatched classification", departmentId: department.id,
    jobPositionId: alternatePosition.id, responsibleHrUserId: reviewer.id, employmentType: "FULL_TIME", workMode: "REMOTE", numberOfOpenings: 1,
    description: "Synthetic invalid placement must not cross departments.", responsibilities: "", minimumQualifications: "", preferredQualifications: "", requiredDocuments: "", screeningQuestions: "" }),
    organizationId, actorUserId: reviewer.id }))).rejects.toThrow("does not belong to the selected department");
  await prisma.hrJobPosition.update({ where: { id: position.id }, data: { active: false } });
  await expect(run(tx => createVacancy(tx, { ...vacancyInput.parse({ title: "Inactive position", departmentId: department.id,
    jobPositionId: position.id, responsibleHrUserId: reviewer.id, employmentType: "FULL_TIME", workMode: "REMOTE", numberOfOpenings: 1,
    description: "Synthetic inactive placement must not be used for recruitment.", responsibilities: "", minimumQualifications: "", preferredQualifications: "", requiredDocuments: "", screeningQuestions: "" }),
    organizationId, actorUserId: reviewer.id }))).rejects.toThrow("inactive");
  await prisma.hrJobPosition.update({ where: { id: position.id }, data: { active: true } });
  const change = (to: "PENDING_APPROVAL" | "APPROVED" | "OPEN", expectedVersion: number, actorUserId: string) =>
    run(tx => transitionVacancy(tx, { vacancyId: draft.id, organizationId, actorUserId, expectedVersion, reason, to }));
  await change("PENDING_APPROVAL", 1, reviewer.id);
  await change("APPROVED", 2, reviewer.id);
  await expect(change("OPEN", 3, outsider.id)).rejects.toThrow("publication permission");
  await expect(change("OPEN", 3, publisher.id)).resolves.toMatchObject({ status: "OPEN" });
  await expect(run(tx => requireVacancyIntake(tx, draft.id, organizationId))).resolves.toMatchObject({ reviewer: { id: reviewer.id, route: "HR" } });

  // Earlier stages are explicitly synthetic approved fixtures in this test.
  const applicant = await prisma.applicant.create({ data: { organizationId, fullName: "Synthetic candidate", email: `candidate-${ref}@example.invalid` } });
  const application = await prisma.jobApplication.create({ data: {
    organizationId, vacancyId: draft.id, applicationOwnerId: reviewer.id, applicantId: applicant.id,
    applicationId: "SYN-" + ref, roleAppliedFor: draft.title, status: "Offer Pending", privacyConsent: true,
    currentStageOrder: 4, recruitmentStatus: "FINAL_REVIEW",
    stages: { create: Array.from({ length: 8 }, (_, i) => ({
      stageOrder: i + 1, stageKey: "synthetic-" + (i + 1), title: "Synthetic stage " + (i + 1),
      status: i < 3 ? "Approved" : i === 3 ? "Available" : "Locked",
    })) },
  } });
  const scope = { organizationId, applicationId: application.id };
  await expect(run(tx => assertRecruitmentStageAccess(tx, { ...scope, actorUserId: reviewer.id, stage: 3 }))).resolves.toBeTruthy();
  await expect(run(tx => assertRecruitmentStageAccess(tx, { ...scope, actorUserId: outsider.id, stage: 3 }))).rejects.toThrow("eligible HR reviewer");
  const { offer, version } = await run(tx => createOffer(tx, {
    ...scope, actorUserId: reviewer.id, expectedApplicationVersion: application.version,
    positionTitle: position.name, employerName: org.name, workplaceCountry: "NG", timezone: "Africa/Lagos",
    location: "Remote in Nigeria", employmentType: "FULL_TIME", salary: "110000.25", currency: "NGN",
    payFrequency: "MONTHLY", workMode: "REMOTE", start: { kind: "DATE_ONLY", date: "2035-02-20" },
    contractType: "PERMANENT", expiresAt: new Date(Date.now() + 86_400_000), terms: { text: "Synthetic Offer terms" },
  }));
  expect(version).toMatchObject({ startDate: null, startLocalDate: "2035-02-20", startKind: "DATE_ONLY",
    organizationId, departmentId: department.id, departmentNameSnapshot: department.name,
    jobPositionId: position.id, jobPositionNameSnapshot: position.name, positionTitle: position.name });
  expect(contractualStartReached(version, new Date("2035-02-19T22:59:00Z"))).toBe(false);
  expect(contractualStartReached(version, new Date("2035-02-19T23:00:00Z"))).toBe(true);
  const offerScope = { organizationId, offerId: offer.id };
  await run(tx => submitOfferForApproval(tx, { ...offerScope, actorUserId: reviewer.id, reason, expectedVersion: offer.version }));
  await expect(run(tx => approveOffer(tx, { ...offerScope, actorUserId: reviewer.id }))).rejects.toThrow("different authorized reviewer");
  const approved = await run(tx => approveOffer(tx, { ...offerScope, actorUserId: publisher.id }));
  await run(tx => issueOffer(tx, { ...offerScope, actorUserId: reviewer.id, expectedVersion: approved.version, recipient: applicant.email }));
  const decision = { ...offerScope, applicantId: applicant.id, offerVersionId: version.id, method: "PORTAL" };
  await expect(run(tx => acceptOffer(tx, { ...decision, applicantId: outsider.id }))).rejects.toThrow("different applicant");
  const accepted = await run(tx => acceptOffer(tx, decision));
  expect((await run(tx => acceptOffer(tx, decision))).id).toBe(accepted.id);
  await expect(run(tx => requireAgreementOffer(tx, scope))).resolves.toMatchObject({ id: version.id, startDate: null });
  await expect(prisma.hrRecruitmentOfferDelivery.count({ where: { offerId: offer.id } })).resolves.toBe(1);
  await expect(prisma.jobApplication.findUnique({ where: { id: application.id }, select: { currentStageOrder: true } })).resolves.toEqual({ currentStageOrder: 5 });
});
