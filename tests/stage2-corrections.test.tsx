import type { ComponentProps } from "react";
import type { Prisma } from "@prisma/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Stage2SubmissionHistory } from "@/app/admin/applications/[id]/Stage2SubmissionHistory";
import { Stage2Form } from "@/app/track/portal/Stage2Form";
import { stageTwoCorrectionSchema } from "@/lib/hr/recruitment/candidate-corrections";
import {
  loadStage2Correction, stage2CorrectionUploads, Stage2CorrectionChanged,
  Stage2DocumentChanged, stage2DocumentKinds,
} from "@/lib/hr/recruitment/stage2-corrections";
import { lockCandidateStage } from "@/lib/candidate-submission";
import { hrEmailContent } from "@/lib/hr/notifications/worker";
import { stage2CorrectionSubject } from "@/lib/email-templates";
import { resolveEmailSender } from "@/lib/email-senders";
import { queuedRecruitmentTemplates } from "@/lib/hr/notifications/recruitment-email-scope.mjs";

const diagnostic = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ privateUploadVersionDiagnostic: diagnostic }));
vi.mock("@/app/track/actions", () => ({ submitStage2: vi.fn() }));

const stage = { id: "stage", status: "Correction Requested" };
const file = {
  id: "file-private", providerScanEventId: "scan", provider: "aws-s3", storageKey: "quarantine/applicants/app/secret",
  kind: stage2DocumentKinds.primaryIdDocument, applicationId: "app", restricted: true, fileName: "document.pdf",
  mimeType: "application/pdf", releasedAt: new Date(), scanStatus: "CLEAN", sizeBytes: 4000,
};
const decision = { id: "request", action: "Correction Requested", reviewedSubmissionId: "original",
  adminEmail: "hr@example.test", notes: "private note", candidateFacingNote: "Update the city <only>.", createdAt: new Date() };
const submission = {
  id: "original", version: 1, submittedAt: new Date(), documents: [{ id: "link", uploadedDocument: file }],
  payload: { fullLegalName: "Synthetic Person", currentCity: "Old city", applicantPhoneCountryIso: "NG",
    primaryIdNumber: "private number", primaryIdNumberMasked: "****123", secondaryIdNumber: "private number",
    signatureName: "private signature", declarationAccuracy: true, identityProcessingConsent: true, signatureConsent: true },
  signature: { typedName: "Original signature", confirmed: true, signedAt: new Date() },
  stage: { approvals: [decision] },
};
const find = vi.fn();
const tx = { stageSubmission: { findFirst: find } } as unknown as Prisma.TransactionClient;
beforeEach(() => {
  find.mockReset().mockResolvedValue(submission);
  diagnostic.mockReset().mockResolvedValue({ fileExists: true });
});

describe("Stage 2 candidate corrections", () => {
  it.each(["", "   ", "short", "x".repeat(1001)])("requires specific instructions for a correction", instructions => {
    expect(stageTwoCorrectionSchema.safeParse({ submissionId: "submission", instructions }).success).toBe(false);
  });

  it("renders only the candidate-facing reason and allow-listed fields with fresh consent and signature", async () => {
    const record = await loadStage2Correction(tx, "app", stage.id);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({
      where: { stageId: stage.id, stage: { applicationId: "app", stageOrder: 2, status: stage.status } },
      orderBy: { version: "desc" },
    }));
    const markup = renderToStaticMarkup(<Stage2Form email="candidate@example.test" correction={record!.view} />);
    expect(markup).toContain("Correction Requested");
    expect(markup).toContain("Reason for correction");
    expect(markup).toContain("Update the city &lt;only&gt;.");
    expect(markup).toContain('value="Old city"');
    expect(markup).toContain('value="Synthetic Person"');
    expect(markup).toContain('name="reusePrimaryIdDocument"');
    expect(markup).not.toMatch(/private number|private note|private signature|Original signature|quarantine|file-private|document.pdf|checked=""/);
    expect(markup).not.toMatch(/<input[^>]*type="file"[^>]*value=/);
  });

  it.each([null, "different-submission"])("never assigns an unlinked or unrelated reason to the latest submission", async reviewedSubmissionId => {
    find.mockResolvedValue({ ...submission, stage: { approvals: [{ ...decision, reviewedSubmissionId }] } });
    expect((await loadStage2Correction(tx, "app", stage.id))?.view.instructions).toBeNull();
  });

  it("requires exact current, clean custody and ignores posted upload IDs", async () => {
    const data = new FormData();
    data.set("uploadedDocumentId", "foreign");
    data.set("reusePrimaryIdDocument", "on");
    data.set("expectedCorrectionSubmissionId", "superseded");
    await expect(stage2CorrectionUploads(tx, "app", stage, data, [])).rejects.toThrow(Stage2CorrectionChanged);
    data.set("expectedCorrectionSubmissionId", "original");
    await expect(stage2CorrectionUploads(tx, "app", stage, data, [])).resolves.toEqual([file.id]);
    await expect(stage2CorrectionUploads(tx, "app", stage, data, [file.kind])).resolves.toEqual([]);
    diagnostic.mockRejectedValue(new Error("unavailable"));
    await expect(stage2CorrectionUploads(tx, "app", stage, data, [])).rejects.toThrow(Stage2DocumentChanged);
    await expect(stage2CorrectionUploads(tx, "app", { ...stage, status: "Available" }, data, [])).rejects.toThrow(Stage2CorrectionChanged);
  });

  it.each(["Rejected", "Withdrawn", "Hired"])("rejects resubmission after %s even if an old correction remains", async status => {
    const locked = {
      $queryRaw: vi.fn(), applicationAccessCode: { findFirst: async () => ({ application: {
        status, currentStageOrder: 2, stages: [{ stageOrder: 1, status: "Approved" }, { ...stage, stageOrder: 2 }],
      } }) },
    } as unknown as Prisma.TransactionClient;
    await expect(lockCandidateStage(locked, { applicationId: "app", stageId: stage.id, stageOrder: 2, session: "cookie" }))
      .rejects.toThrow("no longer open");
  });

  it("uses Careers branding and excludes identifying information and reasons from the notification", () => {
    const template = "stage-2-correction-requested";
    expect(queuedRecruitmentTemplates).toContain(template);
    expect(resolveEmailSender(template).category).toBe("recruitment");
    expect(stage2CorrectionSubject).toBe("Action Required — Your Zentric Analytics Application");
    const mail = hrEmailContent(template, { ...decision, recipientName: "private name", applicationId: "private id",
      href: "/wrong/private" }, "https://careers.example.test/");
    expect(mail.body).toContain("https://careers.example.test/track");
    expect(mail.html).toContain('href="https://careers.example.test/track"');
    expect(() => hrEmailContent(template, {}, "http://careers.example.test")).toThrow("HTTPS");
    expect(mail.body).toContain("Dear Candidate,");
    expect(mail.html).toContain("Zentric Analytics Careers");
    expect(JSON.stringify(mail)).not.toMatch(/private|Update the city|hr@example|stage 2/i);
  });

  it("keeps earlier decisions separate, with read-only documents and signatures for each version", () => {
    const latest = { ...submission, version: 2, id: "new",
      payload: { ...submission.payload, currentCity: "Updated city" },
      signature: { ...submission.signature, typedName: "Corrected signature" }, documents: [] };
    const history = { ...stage, status: "Under Review", applicationId: "app", submissions: [latest, submission],
      approvals: [decision, { ...decision, id: "unlinked", reviewedSubmissionId: null, candidateFacingNote: "Unlinked instructions" }],
    } as unknown as ComponentProps<typeof Stage2SubmissionHistory>["stage"];
    const markup = renderToStaticMarkup(<Stage2SubmissionHistory stage={history} />);
    const [current, historical, unlinked] = markup.split("</details>");
    expect(current).toContain("Version 2 · Corrected submission (latest) · Under Review");
    expect(current).toContain("Updated city");
    expect(current).toContain("Corrected signature");
    expect(current).not.toContain("Original signature");
    expect(historical).toContain("Version 1 · Original submission · Correction Requested");
    expect(historical).toContain("Old city");
    expect(historical).toContain("Original signature");
    expect(historical).toContain("document.pdf");
    expect(historical).toContain("Update the city");
    expect(historical).not.toContain("Unlinked instructions");
    expect(unlinked).toContain("Unlinked instructions");
    expect(markup).not.toMatch(/<form|expectedSubmissionId|identityInspectionSubmissionId|private number|private note/);
  });
});
