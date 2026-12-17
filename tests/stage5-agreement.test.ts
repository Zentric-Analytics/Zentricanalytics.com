import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { adminStage5AgreementAction } from "@/app/admin/applications/actions";
import { agreementContentDigest } from "@/lib/hr/recruitment/agreement-revisions";
import { stage5AgreementSchema } from "@/lib/hiring";

const mocks = vi.hoisted(() => ({ prisma: {} as Record<string, unknown>, requireTerms: vi.fn(), enqueue: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (target: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { target }); } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/hr/permissions/authorize", () => ({ requireAuthenticatedUser: async () => ({ user: { id: "reviewer", organizationId: "org", email: "reviewer@example.invalid" } }) }));
vi.mock("@/lib/hr/recruitment/stage-access", () => ({ assertRecruitmentStageAccess: vi.fn() }));
vi.mock("@/lib/hr/notifications/outbox", () => ({ enqueueHrEmail: mocks.enqueue }));
vi.mock("@/lib/hr/recruitment/agreement-revisions", async (original) => ({
  ...await original<typeof import("@/lib/hr/recruitment/agreement-revisions")>(), requireAgreementOffer: mocks.requireTerms,
}));

describe("Stage 5 employment agreement workflow source checks", () => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const migration = readFileSync("prisma/migrations/20260625000000_stage5_employment_agreement/migration.sql", "utf8");
  const hiring = readFileSync("src/lib/hiring.ts", "utf8");
  const adminActions = readFileSync("src/app/admin/applications/actions.ts", "utf8");
  const trackActions = readFileSync("src/app/track/actions.ts", "utf8");
  const adminPage = readFileSync("src/app/admin/applications/[id]/RecruitmentDetail.tsx", "utf8");
  const portal = readFileSync("src/app/track/portal/page.tsx", "utf8");
  const emails = readFileSync("src/lib/email-templates.ts", "utf8");

  it("accepts the longest inherited department and position label supported by the directory", () => {
    const parsed = stage5AgreementSchema.safeParse({
      title: "Employment agreement", version: "1", agreementText: "Synthetic agreement text long enough for validation.",
      roleOffered: "P".repeat(100), departmentTeam: `${"D".repeat(100)} · ${"P".repeat(100)}`,
      startDate: "2035-02-20", workMode: "REMOTE", compensationSalary: "100000 NGN", workingHours: "40 hours per week",
      dutiesAndResponsibilities: "Synthetic duties", confidentialityAndDataProtection: "Protect information", equipmentAndSystemAccess: "Approved equipment",
    });
    expect(parsed.success).toBe(true);
    expect(readFileSync("src/app/admin/applications/[id]/Stage5DraftForm.tsx", "utf8")).toContain("maxLength: 203");
  });

  it("extends EmploymentAgreement safely for Stage 5 persistence", () => {
    for (const field of ["title", "releasedAt", "releasedByAdminEmail", "candidateSubmittedAt", "approvedAt", "updatedAt", "roleSchedule"]) expect(schema).toContain(field);
    expect(migration).toContain("ALTER TABLE \"EmploymentAgreement\" ADD COLUMN");
  });

  it("adds server-side schemas and actions for admin and candidate Stage 5", () => {
    expect(hiring).toContain("stage5AgreementSchema");
    expect(hiring).toContain("stage5CandidateSubmissionSchema");
    expect(adminActions).toContain("adminStage5AgreementAction");
    expect(adminActions).toContain("adminStage5Action");
    expect(trackActions).toContain("submitStage5");
  });

  it("persists submission, signature, audit, review, approval, correction, reject, and Stage 6 unlock transitions", () => {
    expect(trackActions).toContain("tx.stageSubmission.create");
    expect(trackActions).toContain("tx.electronicSignature.create");
    expect(trackActions).toContain("Applicant submitted Stage 5 agreement");
    expect(adminActions).toContain("stage6.status === 'Locked'");
    expect(adminActions).toContain("status: 'Onboarding Pending', currentStageOrder: 6");
    expect(adminActions).toContain("Admin requested Stage 5 correction");
    expect(adminActions).toContain("Admin rejected Stage 5");
  });

  it("renders admin and candidate production Stage 5 workspaces and emails", () => {
    expect(adminPage).toContain("Stage 5 Agreement / onboarding · Employment Agreement + Role Schedule");
    expect(adminPage).toContain("action={adminStage5AgreementAction}");
    expect(adminPage).toContain("action={adminStage5Action}");
    expect(adminPage).toContain("const timelineStages = stageDefinitions.map");
    expect(portal).toContain("Employment agreement unlocks after offer acceptance.");
    expect(portal).toContain("Your employment agreement is being prepared.");
    expect(portal).toContain("action={submitStage5}");
    for (const template of ["stage5AgreementReleasedEmail", "stage5CorrectionRequestedEmail", "stage5RejectedEmail", "stage6UnlockedEmail"]) expect(emails).toContain(template);
  });
});

describe("governed agreement release history", () => {
  it.each([
    { prior: { version: 1 }, legacyVersion: 1, releasedAt: null, next: 2 },
    { prior: null, legacyVersion: 5, releasedAt: new Date("2026-12-06"), next: 6 },
  ])("allocates immutable v$next with no active revision", async ({ prior, legacyVersion, releasedAt, next }) => {
    const updatedAt = new Date("2026-12-07T10:55:00Z");
    const roleSchedule = { roleOffered: "Analyst", departmentTeam: "", reportingManager: "", startDate: "2026-12-08", workMode: "HYBRID",
      compensationSalary: "53000 USD", probationPeriod: "", workingHours: "40 hours", dutiesAndResponsibilities: "Synthetic duties",
      confidentialityAndDataProtection: "Protect information", equipmentAndSystemAccess: "Approved equipment", specialConditions: "", agreementExpiryDate: "" };
    const content = { title: "Employment agreement", agreementText: "Current approved employment terms for the synthetic role.", roleSchedule };
    const digest = agreementContentDigest("accepted-offer-v2", content);
    const current = { id: "agreement", updatedAt, status: "Draft", activeRevision: null, version: legacyVersion, releasedAt,
      ...content, draftVersion: 1, draftDigest: digest, draftAcceptedOfferVersionId: "accepted-offer-v2" };
    const stage = { id: "stage-five", stageOrder: 5, status: "Available" };
    const app = { id: "case", currentStageOrder: 5, status: "Agreement Pending", applicationId: "synthetic-case",
      applicant: { email: "applicant@example.invalid" }, stages: [stage], offer: { status: "Accepted" }, employmentAgreement: current };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: "case" }]),
      jobApplication: { findUniqueOrThrow: vi.fn().mockResolvedValue(app), update: vi.fn() },
      hiringStage: { findFirstOrThrow: vi.fn().mockResolvedValue(stage), update: vi.fn() },
      employmentAgreement: { findUnique: vi.fn().mockResolvedValue(current), upsert: vi.fn().mockResolvedValue(current), update: vi.fn() },
      employmentAgreementRevision: { findFirst: vi.fn().mockResolvedValue(prior), create: vi.fn().mockResolvedValue({ id: "renewed", version: next, releasedAt: updatedAt }) },
      auditLog: { create: vi.fn() },
    };
    Object.assign(mocks.prisma, { jobApplication: { findUnique: vi.fn().mockResolvedValue(app) },
      $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx) });
    mocks.requireTerms.mockResolvedValue({ id: "accepted-offer-v2", positionTitle: "Analyst", startLocalDate: "2026-12-08", salary: 53000, currency: "USD", workMode: "HYBRID" });
    const form = new FormData();
    const inputs = { applicationDbId: "case", action: "release", expectedAgreementRevision: updatedAt.toISOString(),
      expectedDraftVersion: "1", expectedDraftDigest: digest, agreementText: "Unsaved browser change must never be released.", title: "Untrusted request title" };
    for (const [name, value] of Object.entries(inputs)) form.set(name, value);

    await expect(adminStage5AgreementAction(form)).rejects.toMatchObject({ target: "/hr/recruitment/case?success=stage5_released" });
    expect(tx.employmentAgreementRevision.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: { agreementId: "agreement" }, orderBy: { version: "desc" }, select: { version: true },
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.employmentAgreementRevision.findFirst.mock.invocationCallOrder[0]);
    expect(tx.employmentAgreementRevision.create).toHaveBeenCalledExactlyOnceWith({ data: expect.objectContaining({
      agreementId: "agreement", acceptedOfferVersionId: "accepted-offer-v2", version: next,
      title: content.title, agreementText: content.agreementText, roleSchedule: content.roleSchedule, contentDigest: digest,
    }) });
    expect(tx.employmentAgreement.update).toHaveBeenCalledWith({ where: { id: "agreement" },
      data: expect.objectContaining({ activeRevisionId: "renewed", version: next }) });
  });
});
