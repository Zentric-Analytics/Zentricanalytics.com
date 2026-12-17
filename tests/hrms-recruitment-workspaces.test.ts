import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assessmentInput } from "../src/lib/hr/recruitment/assessments";

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

describe("Unit 3 connected recruitment workspaces", () => {
  it("displays the named responsible HR person separately from the hiring team", () => {
    const page = read("src/app/hr/admin/applications/[id]/RecruitmentTools.tsx");
    expect(page).toContain('responsibleHrUser: { select: { email: true } }');
    expect(page).toContain('<Info name="Responsible HR" value={vacancy?.responsibleHrUser?.email ?? "Not assigned — named HR person required"} />');
    expect(page).toContain('<Info name="Hiring Team" value={vacancy?.hiringTeam?.name ?? "Not assigned"} />');
    expect(page).not.toContain("responsibleHrTeam");
    expect(read("src/app/hr/recruitment/[id]/tools/page.tsx")).toContain("requireRecruitmentRead(id)");
    expect(read("src/app/admin/applications/[id]/RecruitmentDetail.tsx")).toContain("tools?.profile");
  });

  it("validates assessment creation inputs and evaluator assignment", () => {
    const parsed = assessmentInput.parse({
      organizationId: "cm1234567890123456789012",
      applicationId: "cm1234567890123456789013",
      assessmentType: "Technical exercise",
      instructions: "Complete the authorized staging exercise.",
      evaluatorId: "cm1234567890123456789014",
      dueAt: "2026-08-10T12:00:00Z",
    });
    expect(parsed.assessmentType).toBe("Technical exercise");
    expect(parsed.dueAt).toBeInstanceOf(Date);
  });

  it("recovers assessment progression only when a completed interview exists", () => {
    const assessments = read("src/lib/hr/recruitment/assessments.ts");
    expect(assessments).toContain('application.recruitmentStatus === "INTERVIEW_PENDING"');
    expect(assessments).toContain('status: "COMPLETED"');
    expect(assessments).toContain("if (!completedInterview) throw new Error");
  });

  it("rejects incomplete assessment configuration", () => {
    expect(() => assessmentInput.parse({
      organizationId: "bad",
      applicationId: "bad",
      assessmentType: "",
      instructions: "",
      evaluatorId: "bad",
    })).toThrow();
  });

  it("connects application review actions to domain services and inline results", () => {
    const actions = read("src/app/hr/admin/applications/[id]/actions.ts");
    const form = read("src/app/hr/admin/applications/[id]/WorkflowActionForm.tsx");
    for (const operation of [
      "transitionApplication",
      "scheduleInterview",
      "changeInterview",
      "saveInterviewFeedback",
      "submitInterviewFeedback",
      "createAssessment",
      "updateAssessment",
      "createOffer",
      "submitOfferForApproval",
      "approveOffer",
      "issueOffer",
    ]) expect(actions).toContain(operation);
    expect(form).toContain("useActionState");
    expect(form).toContain('role={state.status === "error" ? "alert" : "status"}');
  });

  it("renders complete applicant, interview, assessment, and offer workspaces", () => {
    const page = read("src/app/hr/admin/applications/[id]/RecruitmentTools.tsx");
    for (const section of [
      "Application statement, answers and upload records",
      "Screening answers",
      "Documents and exact versions",
      "Interviews and private feedback",
      "Assessments",
      "Versioned offer",
      "Immutable stage history",
    ]) expect(page).toContain(section);
    expect(page).not.toContain("prisma.hrDepartment.findMany");
    expect(page).not.toContain('name: "positionId"');
    expect(page).toContain('name: "employerName", label: "Registered employer name"');
    expect(page).toContain('name: "timezone", label: "Workplace time zone"');
    const actions = read("src/app/hr/admin/applications/[id]/actions.ts");
    expect(actions).toContain("contractualOfferDraftInput.parse");
    const offerInput = read("src/lib/hr/recruitment/offer-input.ts");
    expect(offerInput).not.toContain('positionId: selectId("open position")');
    const offers = read("src/lib/hr/recruitment/offers.ts");
    expect(offers).toContain("offerVersionInput.parse");
  });

  it("keeps submitted interviewer feedback private and locked", () => {
    const interviews = read("src/lib/hr/recruitment/interviews.ts");
    const page = read("src/app/hr/admin/applications/[id]/RecruitmentTools.tsx");
    expect(interviews).toContain("You are not assigned to this interview.");
    expect(interviews).toContain("Submitted interview feedback is locked.");
    expect(interviews).toContain("interviewerId: input.interviewerId");
    expect(interviews).toContain("lockScreeningApplication(tx, input)");
    expect(interviews).toContain("reconcileScreeningProgress(tx, input)");
    expect(page).toContain("interviewReplacements.length > 0 || ['SHORTLISTED', 'INTERVIEW_PENDING', 'FINAL_REVIEW'].includes(application.recruitmentStatus)");
  });

  it("binds offer approval, issuance, and acceptance to exact immutable versions", () => {
    const offers = read("src/lib/hr/recruitment/offers.ts");
    expect(offers).toContain("offerVersionId: offer.activeVersionId");
    expect(offers).toContain("activeVersionId: input.offerVersionId");
    expect(offers).toContain("acceptedVersionId: input.offerVersionId");
    expect(offers).toContain("/track?applicationId=");
    expect(offers).not.toContain("/careers/offers/");
    expect(offers).toContain("initializeHandoverRequirements");
  });

  it("exposes the exact governed offer in the verified candidate portal", () => {
    const portal = read("src/app/track/portal/page.tsx");
    const actions = read("src/app/track/actions.ts");
    expect(portal).toContain("Governed employment offer · exact version");
    expect(portal).toContain("Accept exact offer");
    expect(actions).toContain("acceptGovernedOffer");
    expect(actions).toContain('isolationLevel: "Serializable"');
  });

  it("connects HR handover controls to exact requirements and routes final conversion to Stage 8", () => {
    const actions = read("src/app/hr/admin/handovers/[id]/actions.ts");
    const page = read("src/app/hr/admin/handovers/[id]/page.tsx");
    for (const operation of [
      "transitionHandover",
      "reviewRecruitmentDocument",
      "updateRecruitmentRequirement",
      "reassignHandoverOwner",
    ]) expect(actions).toContain(operation);
    expect(page).toContain("Pre-hire eligibility:");
    expect(page).toContain("Pre-hire conversion: COMPLETED");
    expect(page).toContain("This handover is linked to its employee record.");
    expect(page).toContain("The primary administrator records the conversion at Stage 8.");
    expect(read("src/app/admin/applications/actions.ts")).toContain("await completeReviewedRecruitment");
    expect(actions).not.toContain("convertApprovedHandoverToPreHire");
    expect(page).toContain("entityId: { in: governedEntityIds }");
    expect(page).not.toContain('entityType: { in: ["HrRecruitmentRequirement", "HrRecruitmentDocumentReview"] }');
  });

  it("hides stale legacy stage progress after the governed offer lifecycle begins", () => {
    const portal = read("src/app/track/portal/page.tsx");
    expect(portal).toContain("governedLifecycleActive");
    expect(portal).toContain("Governed lifecycle status");
    expect(portal).toContain("After acceptance, the remaining agreement and onboarding steps appear below.");
  });

  it("checks the accepted contractual date and account readiness before employee activation", () => {
    const activation = read("src/lib/hr/recruitment/prehire.ts");
    const page = read("src/app/hr/recruitment/[id]/access/page.tsx");
    expect(activation).toContain("contractualStartReached(term, now)");
    expect(activation).toContain("CURRENT_EMAIL_VERIFICATION_REQUIRED");
    expect(activation).toContain("security_setup_incomplete");
    expect(page).toContain("Activate employee manually (authorized recovery)");
  });

  it("links every handover and pre-hire queue record to an actionable workspace", () => {
    const queue = read("src/app/hr/recruitment/RecruitmentReadiness.tsx");
    expect(queue).toContain("Review HR handover");
    expect(queue).toContain("Manage employee access");
  });

  it("preserves document versions and blocks stale verification after replacement", () => {
    const portalActions = read("src/app/track/actions.ts");
    const portal = read("src/app/track/portal/page.tsx");
    const handover = read("src/lib/hr/recruitment/handover.ts");
    expect(portalActions).toContain("submitGovernedDocumentReplacement");
    expect(portalActions).toContain("replacedById: replacement.id");
    expect(portalActions).toContain("documentVersion: review.documentVersion + 1");
    expect(portal).toContain("Earlier versions remain preserved for audit history.");
    expect(handover).toContain("A newer document version was submitted. Review the latest version.");
    expect(handover).toContain("where: { id: existingReview.id, replacedById: null }");
    expect(handover).toContain("if (claimed.count !== 1)");
    expect(handover).not.toContain("hrRecruitmentDocumentReview.upsert");
  });
});
