import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { stage3InstructionSchema } from "@/lib/hiring";
import { releaseStage3Instructions } from "@/lib/hr/recruitment/stage3-instructions";
import { approveStage3 } from "@/lib/workflow";

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
  if (url.hostname !== "127.0.0.1" || (url.pathname !== "/stage3_remediation" && !(url.port === "55439" && (url.pathname === "/zentric_purge_acceptance_final" || url.pathname === "/zentric_final_release_acceptance_20261214")))) throw new Error("Requires the disposable Stage 3 database.");
  const [database] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (database.name !== url.pathname.slice(1)) throw new Error("Unexpected PostgreSQL database.");
});
afterAll(() => prisma.$disconnect());

it("serializes duplicate releases, preserves reviewed submissions and blocks unauthorized or closed writes", async () => {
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
  const release = (data = terms, revision = "", actor = scope) =>
    prisma.$transaction(tx => releaseStage3Instructions(tx, actor, data, revision));

  await expect(release(terms, "", { ...scope, actorUserId: outsider.id })).rejects.toThrow("assigned, eligible HR reviewer");
  const outcomes = await Promise.all([release(), release()]);
  expect(outcomes.map(result => result.operation).sort()).toEqual(["released", "unchanged"]);
  const revision = outcomes[0].metadata.updatedAt!;
  await expect(release({ ...terms, title: "Stale update" })).rejects.toMatchObject({ code: "changed" });
  expect(await prisma.auditLog.count({ where: { applicationId: app.id, action: "Admin released Stage 3 instructions" } })).toBe(1);

  await prisma.stageSubmission.create({ data: { stageId: stage.id, version: 1, status: "Under Review",
    payload: { kind: "assessment-response", response: "Synthetic assessment response" } } });
  await prisma.hiringStage.update({ where: { id: stage.id }, data: { status: "Under Review" } });
  await expect(approveStage3(app.id, owner.email)).rejects.toThrow("required screening response");

  const response = await prisma.stageSubmission.create({ data: { stageId: stage.id, version: 2, status: "Under Review",
    payload: { declarationAccuracy: true, availability: "Synthetic availability" } } });
  const update = await release({ ...terms, title: "Updated Stage 3" }, revision);
  expect(update.operation).toBe("updated");
  await expect(release({ ...terms, requiresUpload: true }, update.metadata.updatedAt)).rejects.toMatchObject({ code: "response_exists" });
  expect((await prisma.hiringStage.findUniqueOrThrow({ where: { id: stage.id } })).status).toBe("Under Review");
  expect(await prisma.stageSubmission.findUnique({ where: { id: response.id } })).toEqual(response);
  expect((await prisma.jobApplication.findUniqueOrThrow({ where: { id: app.id } })).currentStageOrder).toBe(3);
  await approveStage3(app.id, owner.email);
  expect((await prisma.jobApplication.findUniqueOrThrow({ where: { id: app.id } })).currentStageOrder).toBe(4);
  await expect(release(terms, update.metadata.updatedAt)).rejects.toMatchObject({ code: "closed" });
});
