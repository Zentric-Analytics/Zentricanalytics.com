import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { sealHrCredential } from "@/lib/hr/auth/crypto";
import { hasCurrentPrimaryAdminAuthority } from "@/lib/hr/permissions/primary-admin";
import { approveOffer, createOffer, rejectOfferApproval } from "@/lib/hr/recruitment/offers";

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
  if (process.env.APP_ENV !== "staging" || url.hostname !== "127.0.0.1" || url.pathname !== "/offer_remediation") {
    throw new Error("Requires the dedicated loopback offer_remediation database and staging-mode MFA.");
  }
  const [database] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (database.name !== "offer_remediation") throw new Error("Unexpected PostgreSQL database.");
});
afterAll(() => prisma.$disconnect());

async function fixture() {
  const stamp = randomUUID();
  const organization = await prisma.hrOrganization.create({ data: { slug: "synthetic-authority-" + stamp, name: "Synthetic authority tenant" } });
  const organizationId = organization.id;
  const role = await prisma.hrRole.create({ data: { organizationId, key: "ADMIN", name: "Synthetic Administrator" } });
  for (const key of ["offer.approve", "offer.create"]) {
    const permission = await prisma.hrPermission.create({ data: { organizationId, key } });
    await prisma.hrRolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
  }
  async function user(name: string, isPrimaryAdmin: boolean) {
    const user = await prisma.hrUser.create({ data: {
      organizationId, email: `${name}-${stamp}@example.test`, status: "ACTIVE", isPrimaryAdmin, mfaEnabled: true,
      mfaSecretEncrypted: sealHrCredential("JBSWY3DPEHPK3PXP", "synthetic-only-offer-integration-secret"),
    } });
    const grant = await prisma.hrUserRole.create({ data: { userId: user.id, roleId: role.id } });
    return { id: user.id, grant: grant.id, organizationId };
  }
  const primary = await user("primary", true);
  const ordinary = await user("ordinary", false);
  const department = await prisma.hrDepartment.create({ data: { organizationId, name: "Synthetic department", code: "AUTH-DEPT" } });
  return { organizationId, primary, ordinary, department, stamp };
}

it("rejects cross-tenant and revoked primary administrator grants", async () => {
  const { organizationId, primary } = await fixture();
  const context = { organizationId, actorUserId: primary.id };
  const eligible = (scope = context) => prisma.$transaction(tx => hasCurrentPrimaryAdminAuthority(tx, scope, "offer.approve"));
  expect(await eligible()).toBe(true);
  expect(await eligible({ ...context, organizationId: (await fixture()).organizationId })).toBe(false);
  await prisma.hrUserRole.update({ where: { id: primary.grant }, data: { revokedAt: new Date() } });
  expect(await eligible()).toBe(false);
});

it("keeps ordinary authors from deciding their active offer version even as vacancy creator", async () => {
  const { organizationId, ordinary, department, stamp } = await fixture();
  const actorUserId = ordinary.id;
  const team = await prisma.hrHiringTeam.create({ data: { organizationId, name: "Synthetic team", createdById: actorUserId } });
  const vacancy = await prisma.hrVacancy.create({ data: {
    organizationId, vacancyNumber: "synthetic-" + stamp, publicSlug: "synthetic-" + stamp, departmentId: department.id,
    title: "Synthetic vacancy", hiringTeamId: team.id, vacancyOwnerId: actorUserId, responsibleHrTeamId: team.id,
    employmentType: "FULL_TIME", workMode: "REMOTE", numberOfOpenings: 1, description: "Synthetic",
    responsibilities: [], minimumQualifications: [], preferredQualifications: [], requiredDocuments: [], screeningQuestions: [],
    createdById: actorUserId, updatedById: actorUserId,
  } });
  const applicant = await prisma.applicant.create({ data: { organizationId, fullName: "Synthetic applicant", email: stamp + "@example.test" } });
  const application = await prisma.jobApplication.create({ data: {
    organizationId, applicantId: applicant.id, vacancyId: vacancy.id, applicationId: "synthetic-" + stamp,
    currentStageOrder: 4, status: "Offer Pending", recruitmentStatus: "OFFER_PENDING_APPROVAL", roleAppliedFor: vacancy.title,
    stages: { create: { stageOrder: 3, stageKey: "screening", title: "Screening", status: "Approved" } },
  } });
  const offer = await prisma.hrRecruitmentOffer.create({ data: {
    organizationId, applicationId: application.id, createdById: actorUserId, updatedById: actorUserId, status: "PENDING_APPROVAL",
  } });
  const version = await prisma.hrRecruitmentOfferVersion.create({ data: {
    offerId: offer.id, version: 1, createdById: actorUserId, positionTitle: vacancy.title, departmentId: department.id,
    legalEntityId: department.id, employmentType: "FULL_TIME", salary: "100.25", currency: "NGN", payFrequency: "MONTHLY",
    workMode: "REMOTE", startDate: new Date("2099-02-01"), expiresAt: new Date("2099-01-01"), contractType: "PERMANENT",
    allowances: {}, benefits: {}, terms: { text: "Synthetic" },
  } });
  await prisma.hrRecruitmentOffer.update({ where: { id: offer.id }, data: { activeVersionId: version.id } });
  const input = { organizationId, actorUserId, actorRole: "ADMIN", offerId: offer.id, expectedVersion: offer.version };
  await expect(prisma.$transaction(tx => approveOffer(tx, { ...input, comments: "Synthetic approval" }))).rejects.toThrow("different authorized reviewer");
  await expect(prisma.$transaction(tx => rejectOfferApproval(tx, { ...input, reason: "Synthetic rejection" }))).rejects.toThrow("different authorized reviewer");
  expect(await prisma.hrRecruitmentOfferApproval.count({ where: { offerId: offer.id } })).toBe(0);
  expect(await prisma.hrRecruitmentOfferDelivery.count({ where: { offerId: offer.id } })).toBe(0);
  expect((await prisma.hrRecruitmentOffer.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe("PENDING_APPROVAL");
});

it("rejects a direct draft submission for an open position in a different department", async () => {
  const { organizationId, primary, department, stamp } = await fixture();
  const actorUserId = primary.id;
  const effectiveFrom = new Date("2020-01-01");
  const entity = await prisma.hrLegalEntity.create({ data: {
    organizationId, code: "OFFER-ENTITY", name: "Synthetic entity", countryCode: "NG",
    defaultCurrency: "NGN", timezone: "Africa/Lagos", effectiveFrom,
  } });
  const location = await prisma.hrLocation.create({ data: {
    organizationId, legalEntityId: entity.id, code: "OFFER-LOCATION", name: "Synthetic worksite",
    locationType: "HEAD_OFFICE", countryCode: "NG", timezone: "Africa/Lagos", effectiveFrom,
  } });
  const position = await prisma.hrPosition.create({ data: {
    organizationId, departmentId: department.id, legalEntityId: entity.id, code: "OPEN",
    title: "Synthetic open position", lifecycleStatus: "OPEN", effectiveFrom,
  } });
  const team = await prisma.hrHiringTeam.create({ data: { organizationId, name: "Synthetic team", createdById: actorUserId } });
  const vacancy = await prisma.hrVacancy.create({ data: {
    organizationId, vacancyNumber: "synthetic-" + stamp, publicSlug: "synthetic-" + stamp, departmentId: department.id,
    title: "Synthetic vacancy", hiringTeamId: team.id, vacancyOwnerId: actorUserId, responsibleHrTeamId: team.id,
    legalEntityId: entity.id, locationId: location.id, employmentType: "FULL_TIME", workMode: "REMOTE",
    numberOfOpenings: 1, description: "Synthetic", responsibilities: [], minimumQualifications: [],
    preferredQualifications: [], requiredDocuments: [], screeningQuestions: [], createdById: actorUserId, updatedById: actorUserId,
  } });
  const applicant = await prisma.applicant.create({ data: { organizationId, fullName: "Synthetic applicant", email: stamp + "@example.test" } });
  const application = await prisma.jobApplication.create({ data: {
    organizationId, applicantId: applicant.id, vacancyId: vacancy.id, applicationId: "synthetic-" + stamp,
    currentStageOrder: 4, status: "Offer Pending", recruitmentStatus: "FINAL_REVIEW", roleAppliedFor: vacancy.title,
    stages: { create: { stageOrder: 3, stageKey: "screening", title: "Screening", status: "Approved" } },
  } });

  await expect(prisma.$transaction(tx => createOffer(tx, {
    organizationId, actorUserId, applicationId: application.id, positionTitle: position.title, employerName: "Synthetic employer", location: "Lagos, Nigeria", workplaceCountry: "NG", timezone: "Invalid/Timezone",
    employmentType: "FULL_TIME", workMode: "REMOTE",
    contractType: "PERMANENT", payFrequency: "MONTHLY", salary: "1000.25", currency: "NGN",
    expiresAt: "2099-01-01T15:00", start: { kind: "DATE_ONLY", date: "2099-02-01" }, terms: { text: "Synthetic terms" },
  }))).rejects.toMatchObject({ field: "timezone" });

  expect(await prisma.hrRecruitmentOffer.count({ where: { applicationId: application.id } })).toBe(0);
  expect(await prisma.jobApplication.findUnique({ where: { id: application.id }, select: { version: true } })).toEqual({ version: application.version });
});
