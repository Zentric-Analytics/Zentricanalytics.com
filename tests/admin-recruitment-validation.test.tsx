// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StageReviewForm } from "@/app/admin/applications/[id]/StageReviewForm";
import { Stage5DraftForm } from "@/app/admin/applications/[id]/Stage5DraftForm";
import { Stage8ChecklistControls } from "@/app/admin/applications/[id]/Stage8ChecklistControls";
import { Stage8ReopenConfirmation } from "@/app/admin/applications/[id]/Stage8ReopenConfirmation";
import { WorkflowActionForm } from "@/app/hr/admin/applications/[id]/WorkflowActionForm";
import { HandoverActionForm } from "@/app/hr/admin/handovers/[id]/HandoverActionForm";
import { OfferDraftForm } from "@/app/hr/admin/applications/[id]/OfferDraftForm";
import { OrganizationRecordForm, type OrganizationField } from "@/components/OrganizationRecordForm";

const mocks = vi.hoisted(() => ({ submit: vi.fn(), router: { replace: vi.fn(), refresh: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));
vi.mock("@/app/admin/applications/actions", () => ({
  saveStage5DraftFormAction: mocks.submit, adminStage8ReopenAction: mocks.submit,
}));
vi.mock("@/app/hr/admin/handovers/[id]/actions", () => ({ handoverAction: mocks.submit }));
vi.mock("@/app/hr/admin/applications/[id]/actions", () => ({
  reconcileStagesWithStateAction: mocks.submit, transitionApplicationWithStateAction: mocks.submit,
  scheduleInterviewWithStateAction: mocks.submit, manageInterviewWithStateAction: mocks.submit,
  feedbackWithStateAction: mocks.submit, createAssessmentWithStateAction: mocks.submit,
  evaluateAssessmentWithStateAction: mocks.submit, manageOfferWithStateAction: mocks.submit,
}));
vi.mock("@/app/hr/admin/applications/[id]/exception-actions", () => ({
  screeningWaiverAction: mocks.submit, draftAmendmentAction: mocks.submit, reviewAmendmentAction: mocks.submit,
}));

const field = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const fill = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const click = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
function error(name: string) {
  expect(field(name).getAttribute("aria-invalid")).toBe("true");
  return document.getElementById(field(name).getAttribute("aria-describedby")!)!.textContent;
}
const scroll = vi.fn();
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = scroll;
  mocks.submit.mockReset().mockResolvedValue({ status: "success" });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("action-specific administrative review", () => {
  it("directs a Stage 1 correction to instructions and the field group, preserving private notes", () => {
    render(<details><summary>Review</summary><StageReviewForm review="Stage 1" action={mocks.submit}>
      <textarea name="notes" defaultValue="Internal review" />
      <textarea name="candidateInstructions" />
      <label><input type="checkbox" name="correctionFields" value="cv" />Résumé</label>
      <label><input type="checkbox" name="correctionFields" value="skills" />Skills</label>
      <button name="action" value="correction">Request correction</button>
    </StageReviewForm></details>);
    fireEvent.click(screen.getByText("Request correction"));
    expect(document.querySelector("details")!.open).toBe(true);
    expect(document.activeElement).toBe(field("candidateInstructions"));
    expect(scroll.mock.instances[0]).toBe(field("candidateInstructions"));
    expect(error("candidateInstructions")).toMatch(/at least 3/);
    expect(error("correctionFields")).toMatch(/at least one/);
    expect(mocks.submit).not.toHaveBeenCalled();
    fill("candidateInstructions", "Update your skills");
    fireEvent.click(screen.getByLabelText("Skills"));
    expect(document.querySelector("[aria-invalid=true]")).toBeNull();
    expect(field("notes").value).toBe("Internal review");
  });

  it.each([["Stage 2", "Short"], ["Stage 5", "   "]])("requires instructions only for %s corrections", async (stage, value) => {
    render(<StageReviewForm review={stage} action={mocks.submit}>
      <textarea name="candidateInstructions" defaultValue={value} />
      <button name="action" value="correction">Request correction</button>
      <button name="action" value="reject">Reject</button>
    </StageReviewForm>);
    click(/Request correction/);
    expect(error("candidateInstructions")).toMatch(/correct/);
    expect(mocks.submit).not.toHaveBeenCalled();
    click(/Reject/);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
    expect(mocks.submit.mock.calls[0][0].get("action")).toBe("reject");
  });

  it.each(["Stage 3", "Stage 6", "Stage 7"])("permits %s decisions without optional notes", async review => {
    render(<StageReviewForm review={review} action={mocks.submit}>
      <textarea name="notes" /><button name="action" value="approve">Approve</button>
    </StageReviewForm>);
    click(/Approve/);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
  });

  it("checks expiry alternatives only for positive identity decisions", async () => {
    render(<StageReviewForm review="identity" action={mocks.submit}>
      <input name="expiryDate" type="date" />
      <label><input type="checkbox" name="noExpiry" />No expiry</label>
      <label><input type="checkbox" name="qualifiedReviewer" required />Qualified</label>
      <textarea name="reason" required minLength={10} />
      <button name="decision" value="VERIFIED">Verify</button>
      <button name="decision" value="NOT_VERIFIED">Not verified</button>
    </StageReviewForm>);
    click(/^Verify$/);
    expect(error("expiryDate")).toMatch(/expiry/);
    expect(error("qualifiedReviewer")).toBeTruthy();
    expect(error("reason")).toBeTruthy();
    fill("expiryDate", "2000-01-01");
    expect(error("expiryDate")).toMatch(/expired/);
    fireEvent.click(field("noExpiry"));
    expect(error("noExpiry")).toMatch(/Clear/);
    fireEvent.click(field("qualifiedReviewer"));
    fill("reason", "Expired identity document");
    expect(mocks.submit).not.toHaveBeenCalled();
    click(/Not verified/);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
  });

  it("keeps final approval disabled and finds every unconfirmed declaration without submitting", async () => {
    render(<StageReviewForm review="Stage 8" action={mocks.submit}>
      <Stage8ChecklistControls ready />
      <button name="action" value="correction">Correction</button>
    </StageReviewForm>);
    const checks = screen.getAllByRole("checkbox");
    fireEvent.click(checks[1]);
    click(/Review 18 unconfirmed/);
    expect(document.querySelectorAll("[aria-invalid=true]")).toHaveLength(18);
    expect(document.activeElement).toBe(checks[0]);
    expect((checks[1] as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("button", { name: /Finalize/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.submit).not.toHaveBeenCalled();
    fireEvent.click(checks[0]);
    expect(checks[0].getAttribute("aria-invalid")).toBeNull();
    click(/Correction/);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
    expect(mocks.submit.mock.calls[0][0].get("action")).toBe("correction");
  });

  it("retains all 19 confirmations and the finalize action when readiness is satisfied", async () => {
    render(<StageReviewForm review="Stage 8" action={mocks.submit}>
      <input type="hidden" name="expectedHiringEvidenceDigest" value="expected" />
      <Stage8ChecklistControls ready />
    </StageReviewForm>);
    for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
    click(/Finalize/);
    await waitFor(() => expect(mocks.submit).toHaveBeenCalledOnce());
    const values = mocks.submit.mock.calls[0][0] as FormData;
    expect(values.get("action")).toBe("finalize");
    expect(values.get("expectedHiringEvidenceDigest")).toBe("expected");
    expect([...values.values()].filter(value => value === "on")).toHaveLength(19);
  });

  it("keeps reopening confirmation editable when a reason consists mostly of spaces", () => {
    render(<Stage8ReopenConfirmation applicationId="fixture" />);
    click(/Reopen Application/);
    fill("reason", "One        two");
    click(/Confirm Reopening/);
    expect(error("reason")).toMatch(/10/);
    expect(document.activeElement).toBe(field("reason"));
    expect(mocks.submit).not.toHaveBeenCalled();
  });
});

describe("administrative recruitment forms", () => {
  it("keeps agreement terms and flags only missing draft inputs", () => {
    render(<Stage5DraftForm applicationId="fixture" version={1} agreementRevision="" inheritedDepartment={false}
      values={{ roleOffered: "Analyst", startDate: "2030-08-09", workMode: "REMOTE", compensationSalary: "100 USD" }} />);
    fill("workingHours", "Weekdays 9–5");
    click(/Save Stage 5/);
    expect(document.activeElement).toBe(field("title"));
    for (const name of ["title", "dutiesAndResponsibilities", "confidentialityAndDataProtection", "equipmentAndSystemAccess", "agreementText"]) {
      expect(error(name)).toBeTruthy();
    }
    expect(field("workingHours").value).toBe("Weekdays 9–5");
    expect(field("specialConditions").getAttribute("aria-invalid")).toBeNull();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("handles interview attendee selection and local date ordering without resetting the time zone", () => {
    render(<WorkflowActionForm actionName="scheduleInterview" submitLabel="Schedule">
      <input name="timeZone" defaultValue="UTC" required />
      <input type="datetime-local" name="startsAt" defaultValue="2030-01-01T10:00" required />
      <input type="datetime-local" name="endsAt" defaultValue="2030-01-01T09:00" required />
      <select multiple name="participantUserIds" required><option>Reviewer</option></select>
    </WorkflowActionForm>);
    click(/Schedule/);
    expect(error("endsAt")).toMatch(/after/);
    expect(error("participantUserIds")).toBeTruthy();
    fill("timeZone", "No/Such_Zone");
    expect(error("timeZone")).toMatch(/valid time zone/);
    expect(field("startsAt").value).toBe("2030-01-01T10:00");
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("validates the assessment score only when completing and keeps values on a server error", async () => {
    mocks.submit.mockResolvedValueOnce({ status: "error", errors: { comments: "Add evidence of the result." } });
    render(<WorkflowActionForm actionName="evaluateAssessment" submitLabel="Evaluate">
      <select name="to"><option>COMPLETED</option><option>IN_PROGRESS</option></select>
      <input name="score" type="number" min={0} max={100} />
      <input name="outcome" />
      <textarea name="comments" defaultValue="Internal details" />
    </WorkflowActionForm>);
    click(/Evaluate/);
    expect(error("score")).toMatch(/0 to 100/);
    expect(error("outcome")).toMatch(/outcome/);
    expect(mocks.submit).not.toHaveBeenCalled();
    fill("to", "IN_PROGRESS");
    expect(document.querySelector("[aria-invalid=true]")).toBeNull();
    click(/Evaluate/);
    await screen.findByText("Add evidence of the result.");
    expect(document.activeElement).toBe(field("comments"));
    expect(field("comments").value).toBe("Internal details");
    expect(field("to").value).toBe("IN_PROGRESS");
  });

  it("applies the contractual offer schema and only requires start time for date-time offers", () => {
    const fields: OrganizationField[] = [
      { name: "positionTitle", label: "Position", required: true, defaultValue: "Analyst" },
      { name: "currency", label: "Currency", required: true, defaultValue: "123" },
      { name: "timezone", label: "Time zone", required: true, defaultValue: "UTC" },
      { name: "startKind", label: "Start kind", required: true, defaultValue: "DATE_TIME",
        options: [{ label: "Date only", value: "DATE_ONLY" }, { label: "Date and time", value: "DATE_TIME" }] },
      { name: "startDate", label: "Date", type: "date", defaultValue: "2030-05-10", required: true },
      { name: "startTime", label: "Time", type: "time", required: true, visibleWhen: { field: "startKind", value: "DATE_TIME" } },
      { name: "expiresAt", label: "Expiry", type: "datetime-local", required: true, defaultValue: "2001-10-10T10:00" },
    ];
    render(<OfferDraftForm fields={fields} action={mocks.submit} className="" submitLabel="Create offer" />);
    click(/Create offer/);
    expect(error("currency")).toMatch(/letter/);
    expect(error("startTime")).toMatch(/time/);
    expect(error("expiresAt")).toMatch(/future/);
    expect(document.activeElement).toBe(field("currency"));
    fill("startKind", "DATE_ONLY");
    expect(field("startTime")).toBeNull();
    expect(field("positionTitle").value).toBe("Analyst");
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it("submits a complete offer with no optional terms and retains controlled values on a server error", async () => {
    const values = {
      applicationId: "cm1234567890123456789012", expectedApplicationVersion: "1",
      positionTitle: "Analyst", currency: "USD", salary: "25", employmentType: "FULL_TIME", payFrequency: "HOURLY",
      employerName: "Example employer", workplaceCountry: "US", location: "Remote", workMode: "REMOTE", timezone: "UTC",
      contractType: "PERMANENT", startKind: "DATE_ONLY", startDate: "2099-01-02", expiresAt: "2098-12-01T10:00", terms: "Terms here",
    };
    const fields = Object.entries(values).map(([name, defaultValue]) => ({ name, label: name, defaultValue, required: true }));
    mocks.submit.mockResolvedValueOnce({ status: "error", errors: { terms: "Review the contractual terms." } });
    render(<OfferDraftForm fields={fields} action={mocks.submit} className="" submitLabel="Create offer" />);
    click(/Create offer/);
    await screen.findByText("Review the contractual terms.");
    expect(document.activeElement).toBe(field("terms"));
    expect(field("terms").value).toBe(values.terms);
    fill("terms", "Reviewed terms");
    expect(field("terms").getAttribute("aria-invalid")).toBeNull();
    expect(mocks.submit).toHaveBeenCalledOnce();
  });

  it("keeps native submission checks on unrelated organization records", () => {
    render(<OrganizationRecordForm fields={[{ name: "title", label: "Title", required: true }]}
      action={mocks.submit} className="" submitLabel="Save record" />);
    expect(field("title").form?.noValidate).toBe(false);
    click(/Save record/);
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(field("title").getAttribute("aria-invalid")).toBe("false");
  });

  it("requires eligibility evidence only for verification and preserves a reviewer's reason", () => {
    render(<HandoverActionForm label="Update" requirement="RIGHT_TO_WORK">
      <input type="hidden" name="operation" value="REQUIREMENT" />
    </HandoverActionForm>);
    fill("to", "VERIFIED");
    fill("reason", "Short");
    fill("evidenceExpiryUtc", "2000-01-01");
    click(/Update/);
    for (const name of ["documentReviewId", "qualifiedReviewer", "reason", "evidenceExpiryUtc"]) {
      expect(error(name)).toBeTruthy();
    }
    fill("to", "UNDER_REVIEW");
    expect(document.querySelector("[aria-invalid=true]")).toBeNull();
    expect(field("reason").value).toBe("Short");
    expect(mocks.submit).not.toHaveBeenCalled();
  });
});
