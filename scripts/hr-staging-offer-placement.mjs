import { assertSharedStagingDatabase } from "./hr-staging-legacy-counter-fence.mjs";
import { readStagingReleasePhase } from "./hr-staging-maintenance.mjs";

const effectiveFields = { status: true, effectiveFrom: true, effectiveTo: true };

export async function readOfferPlacement(db, applicationId) {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '5000ms'`;
    const [{ checkedAt }] = await tx.$queryRaw`SELECT CURRENT_TIMESTAMP AS "checkedAt"`;
    const application = await tx.jobApplication.findFirst({
      where: { id: applicationId, hrOrganization: { slug: "zentric-analytics" } },
      select: {
        id: true, organizationId: true, roleAppliedFor: true, vacancyId: true, status: true, recruitmentStatus: true,
        currentStageOrder: true, deletedAt: true, stages: { where: { stageOrder: 3 }, select: { status: true } },
      },
    });
    if (!application) return { applicationId, found: false };
    const organizationId = application.organizationId;
    const vacancy = application.vacancyId ? await tx.hrVacancy.findFirst({
      where: { id: application.vacancyId, organizationId },
      select: {
        id: true, title: true, status: true, departmentId: true, legalEntityId: true, locationId: true, gradeId: true,
        department: { select: { organizationId: true, status: true } },
      },
    }) : null;
    const applicationState = {
      found: true, applicationId, checkedAt, status: application.status, recruitmentStatus: application.recruitmentStatus,
      stage: application.currentStageOrder, screening: application.stages.map(stage => stage.status),
      archived: Boolean(application.deletedAt), vacancyId: application.vacancyId,
    };
    if (!vacancy) return { ...applicationState, vacancy: null };
    const [worksite, primaryAdmins] = await Promise.all([
      vacancy.locationId ? tx.hrLocation.findFirst({
        where: { id: vacancy.locationId, organizationId },
        select: { id: true, legalEntityId: true, ...effectiveFields },
      }) : null,
      tx.hrUser.findMany({ where: { organizationId, isPrimaryAdmin: true }, select: { id: true } }),
    ]);
    const primaryIds = primaryAdmins.map(user => user.id);
    const where = {
      organizationId,
      OR: [
        { title: { equals: application.roleAppliedFor, mode: "insensitive" } },
        { title: { equals: vacancy.title, mode: "insensitive" } },
        { departmentId: vacancy.departmentId, lifecycleStatus: { in: ["OPEN", "PARTIALLY_FILLED"] } },
        { approvedById: { in: primaryIds }, lifecycleStatus: { in: ["OPEN", "PARTIALLY_FILLED"] } },
      ],
    };
    const positions = await tx.hrPosition.findMany({
      where,
      select: {
        id: true, code: true, title: true, departmentId: true, legalEntityId: true, gradeId: true, approvedById: true,
        lifecycleStatus: true, updatedAt: true, ...effectiveFields,
        department: { select: { organizationId: true, status: true } },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }], take: 13,
    });
    const relatedEntityIds = [...new Set([vacancy.legalEntityId, worksite?.legalEntityId, ...positions.map(p => p.legalEntityId)].filter(Boolean))];
    const relatedGradeIds = [...new Set([vacancy.gradeId, ...positions.map(p => p.gradeId)].filter(Boolean))];
    const [legalEntities, grades] = await Promise.all([
      tx.hrLegalEntity.findMany({ where: { organizationId, id: { in: relatedEntityIds } }, select: { id: true, ...effectiveFields } }),
      tx.hrGrade.findMany({ where: { organizationId, id: { in: relatedGradeIds } }, select: { id: true, status: true } }),
    ]);
    return {
      ...applicationState,
      vacancy: {
        id: vacancy.id, title: vacancy.title, status: vacancy.status, departmentId: vacancy.departmentId,
        departmentStatus: vacancy.department.organizationId === organizationId ? vacancy.department.status : "OUTSIDE_ORGANIZATION",
        legalEntityId: vacancy.legalEntityId, locationId: vacancy.locationId, gradeId: vacancy.gradeId,
      },
      worksite, legalEntities, grades,
      morePositions: positions.length > 12,
      positions: positions.slice(0, 12).map(({ title, department, approvedById, ...position }) => ({
        ...position, titleMatchesRole: title.toLowerCase() === application.roleAppliedFor.toLowerCase(),
        departmentStatus: department.organizationId === organizationId ? department.status : "OUTSIDE_ORGANIZATION",
        approvedByPrimary: primaryIds.includes(approvedById),
      })),
    };
  }, { isolationLevel: "RepeatableRead", timeout: 12_000 });
}

export async function inspectStagingOfferPlacement(db, env, report) {
  const applicationId = env.HR_STAGING_OFFER_PLACEMENT_APPLICATION_ID;
  if (readStagingReleasePhase(env) !== "maintenance" || env.HR_RELEASE_EXECUTION_CONFIRM !== "apply-approved-release" ||
      env.MIGRATION_DATABASE_URL || !/^c[a-z0-9]{24}$/.test(applicationId ?? "")) {
    throw new Error("Offer placement inspection requires an approved staging maintenance run and application ID.");
  }
  await assertSharedStagingDatabase(db, { ...env, HR_STAGING_RELEASE_PHASE: "shared-default" });
  const evidence = await readOfferPlacement(db, applicationId);
  // Render deploy logs receive only placement metadata, with no applicant details or offer terms.
  report("Staging offer placement inspection " + JSON.stringify(evidence));
}
