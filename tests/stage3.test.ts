import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isStage3InstructionResponse, stage3InstructionSchema } from "../src/lib/hiring";

describe("Stage 3 screening/interview/assessment source checks", () => {
  it("adds generic HiringStage metadata and migration for Stage 3 instructions", () => {
    expect(readFileSync("prisma/schema.prisma", "utf8")).toContain(
      "metadata      Json?",
    );
    expect(
      readFileSync(
        "prisma/migrations/20260622050000_stage3_metadata/migration.sql",
        "utf8",
      ),
    ).toContain('ADD COLUMN IF NOT EXISTS "metadata" JSONB');
  });

  it("candidate portal does not render the lower Stage 3 presentation or upload links", () => {
    const portal = readFileSync("src/app/track/portal/page.tsx", "utf8");
    expect(portal).toContain("Stage 3 unlocks after Stage 2 approval.");
    expect(portal).toContain("Screening details will be shared");
    expect(portal).toContain("Screening instructions");
    expect(portal).toContain("Screening type:");
    expect(portal).toContain("href={stage3Metadata.meetingLink}");
    expect(portal).toContain("stage3Metadata.requiresCandidateResponse");
    expect(portal).toContain("Submit Stage 3");
    expect(portal).toContain("requiresUpload");
    expect(portal).not.toContain(
      "/api/admin/applications/${application.id}/uploads",
    );
  });

  it("candidate Stage 3 action requires a valid session, release, private upload, and safe diagnostics", () => {
    const actions = readFileSync("src/app/track/actions.ts", "utf8");
    expect(actions).toContain("export async function submitStage3");
    expect(actions).toContain("verifiedSessionTokenHash: sha256(session)");
    expect(actions).toContain("application: { deletedAt: null }");
    expect(actions).toContain("metadata.releasedAt");
    expect(actions).toContain("metadata.requiresCandidateResponse");
    expect(actions).toContain("metadata.requiresUpload");
    expect(actions).toContain('success: "stage3_submitted"');
    expect(actions).toContain("validateCvFile");
    expect(actions).toContain("savePrivateUpload");
    expect(actions).toContain("stageSubmission.create");
    expect(actions).toContain("uploadedDocument.create");
    expect(actions).toContain('status: "Under Review"');
    expect(actions).toContain("candidateStage3SubmitDiagnostics");
    const diagnostics = actions.slice(
      actions.indexOf("candidateStage3SubmitDiagnostics"),
    );
    expect(diagnostics).not.toContain("session:");
    expect(diagnostics).not.toContain("file contents");
  });

  it("admin can release, review, correct, reject, and approve Stage 3 to unlock Stage 4", () => {
    const detail = readFileSync(
      "src/app/admin/applications/[id]/RecruitmentDetail.tsx",
      "utf8",
    );
    const actions = readFileSync(
      "src/app/admin/applications/actions.ts",
      "utf8",
    );
    const workflow = readFileSync("src/lib/workflow.ts", "utf8");
    expect(detail).toContain("Stage 3 Screening / Interview / Assessment");
    const form = readFileSync("src/app/admin/applications/[id]/Stage3InstructionForm.tsx", "utf8");
    for (const label of ["Screening setup", "Interview details", "Assessment requirements", "Candidate instructions",
      "Save Stage 3 Draft", "Edit Draft", "Release to Candidate"]) expect(form).toContain(label);
    expect(detail).toContain("Stage3InstructionForm");
    expect(detail).toContain("Candidate response");
    expect(detail).toContain("Uploaded Stage 3 files");
    expect(detail).toContain("AdminDocumentActions");
    expect(actions).toContain("adminStage3InstructionAction");
    expect(actions).toContain("adminStage3Action");
    expect(readFileSync("src/lib/hr/recruitment/stage3-publication.ts", "utf8")).toContain("stage-3-instructions-available");
    expect(workflow).toContain("export async function approveStage3");
    expect(workflow).toContain("stageOrder: 4");
    expect(workflow).toContain("status: 'Offer Pending'");
    expect(workflow).toContain("recordAdminStage3Action");
  });

  it("keeps Stage 3 uploads private/admin-only and avoids conflict markers", () => {
    const portal = readFileSync("src/app/track/portal/page.tsx", "utf8");
    const detail = readFileSync(
      "src/app/admin/applications/[id]/RecruitmentDetail.tsx",
      "utf8",
    );
    const actions = readFileSync("src/app/track/actions.ts", "utf8");
    const storage = readFileSync("src/lib/storage.ts", "utf8");
    for (const source of [portal, detail, actions, storage]) {
      expect(source).not.toContain("<<<<<<<");
      expect(source).not.toContain("=======");
      expect(source).not.toContain(">>>>>>>");
    }
    expect(portal).not.toContain(
      "/api/admin/applications/${application.id}/uploads",
    );
    expect(detail).toContain("AdminDocumentActions");
    expect(actions).toContain("Stage 3 Assessment Upload");
    expect(actions).toContain(
      "deletePrivateUpload(item.storageKey, item.provider, item)",
    );
    expect(storage).not.toContain("console.log");
  });
});

describe("Stage 3 instruction input", () => {
  const input = { title: "Stage 3", instructions: "Please respond in the portal.", interviewMode: "Online" };
  it.each(["Screening", "Interview", "Assessment", "Interview + Assessment"])("accepts valid %s and normalizes blanks", screeningType => {
    const parsed = stage3InstructionSchema.parse({ ...input, screeningType, meetingLink: "   ", location: "  ", deadlineAt: "  " });
    expect(parsed).toMatchObject({ screeningType, meetingLink: "", location: "", deadlineAt: "" });
  });
  it("identifies invalid URLs, impossible dates and oversized fields", () => {
    const parsed = stage3InstructionSchema.safeParse({ ...input, screeningType: "Interview", meetingLink: "javascript:alert(1)",
      scheduledAt: "2026-02-30T09:00", title: "x".repeat(161), instructions: "x".repeat(5001) });
    expect(parsed.error?.issues.map(issue => issue.path[0])).toEqual(expect.arrayContaining(["meetingLink", "scheduledAt", "title", "instructions"]));
  });
  it("requires an interview mode only for applicable screening types", () => {
    expect(stage3InstructionSchema.safeParse({ ...input, screeningType: "Interview", interviewMode: "Not applicable" }).error?.issues[0]?.path).toEqual(["interviewMode"]);
    expect(stage3InstructionSchema.parse({ ...input, screeningType: "Assessment", location: "unused" })).toMatchObject({ interviewMode: "Not applicable", location: "" });
  });
  it("distinguishes the declared instruction response from a governed assessment response", () => {
    expect(isStage3InstructionResponse({ declarationAccuracy: true })).toBe(true);
    expect(isStage3InstructionResponse({ kind: "assessment-response", response: "Synthetic answer" })).toBe(false);
  });
});
