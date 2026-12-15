// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { stage3InstructionSchema } from "@/lib/hiring";
import { Stage3DraftSummary, Stage3InstructionForm } from "@/app/admin/applications/[id]/Stage3InstructionForm";

const action = vi.hoisted(() => vi.fn());
vi.mock("@/app/admin/applications/actions", () => ({ adminStage3InstructionAction: action }));
afterEach(() => { cleanup(); action.mockReset(); });

const draft = {
  version: 2, revision: "reviewed-draft",
  instructions: stage3InstructionSchema.parse({
    title: "Technical interview", screeningType: "Interview + Assessment", interviewMode: "Online",
    meetingLink: "https://example.test/meeting", location: "Lagos", scheduledAt: "2027-02-03T10:00",
    deadlineAt: "2027-02-04T12:00", requiresCandidateResponse: true, requiresUpload: true,
    allowedUploadNote: "Use PDF format.", instructions: "Prepare a short presentation.",
  }),
};
const published = { title: "Previous title", updatedAt: "published-revision" };

it("offers read-only review with the exact persisted instructions and no actions", () => {
  const view = render(<Stage3DraftSummary draft={draft} />);
  expect(view.container.querySelector("button, input, select, textarea")).toBeNull();
  for (const value of Object.values(draft.instructions)) {
    if (typeof value === "string") expect(screen.getByText(value)).toBeTruthy();
  }
  expect(screen.getAllByText("Yes")).toHaveLength(2);
});

it("edits the saved copy, returns to review on refresh and releases only the reviewed revision", async () => {
  const user = userEvent.setup();
  action.mockResolvedValue({ status: "success", message: "Draft saved." });
  const view = render(<Stage3InstructionForm applicationId="app" saved={published} draft={draft} />);
  expect(screen.queryByLabelText(/^Title/)).toBeNull();
  const edit = screen.getByRole("button", { name: "Edit Draft" });
  await user.click(edit);
  expect(edit.isConnected).toBe(false);
  fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "Unsaved change" } });
  const cancel = screen.getByRole("button", { name: "Cancel editing" });
  await user.click(cancel);
  // Chromium can otherwise submit the same button when React changes its type mid-click.
  expect(cancel.isConnected).toBe(false);
  expect(action).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Edit Draft" }));
  expect(action).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Release to Candidate" })).toBeNull();
  expect((screen.getByLabelText(/^Title/) as HTMLInputElement).value).toBe(draft.instructions.title);
  expect((screen.getByLabelText("Assessment upload required") as HTMLInputElement).checked).toBe(true);
  fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "Updated interview" } });
  await user.click(screen.getByRole("button", { name: "Save Stage 3 Draft" }));
  await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  expect(Object.fromEntries(action.mock.calls[0][1])).toMatchObject({
    action: "save", applicationDbId: "app", expectedDraftRevision: draft.revision, expectedRevision: published.updatedAt,
    title: "Updated interview", requiresUpload: "on", requiresCandidateResponse: "on",
  });
  const next = { ...draft, version: 3, revision: "next-draft", instructions: { ...draft.instructions, title: "Updated interview" } };
  view.rerender(<Stage3InstructionForm applicationId="app" saved={published} draft={next} />);
  expect(screen.getByText("Updated interview")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Release to Candidate" }));
  await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
  expect(Object.fromEntries(action.mock.calls[1][1])).toEqual({
    action: "release", applicationDbId: "app", expectedDraftRevision: "next-draft", expectedRevision: published.updatedAt,
  });
});

it("validates every visible field, focuses the first error and excludes inactive interview fields", async () => {
  const user = userEvent.setup();
  action.mockResolvedValue({ status: "error", message: "Stage 3 changed." });
  render(<Stage3InstructionForm applicationId="app" saved={{}} draft={null} />);
  const title = screen.getByLabelText(/^Title/);
  const instructions = screen.getByLabelText(/^Candidate instructions/);
  const type = screen.getByLabelText(/^Screening type/);
  await user.selectOptions(type, "Interview");
  const mode = screen.getByLabelText(/^Interview mode/);
  const link = screen.getByLabelText(/^Meeting link/);
  fireEvent.change(link, { target: { value: "javascript:bad" } });
  const scroll = vi.fn();
  title.scrollIntoView = scroll;
  await user.click(screen.getByRole("button", { name: "Save Stage 3 Draft" }));
  expect(action).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(title);
  expect(scroll).toHaveBeenCalled();
  for (const field of [title, instructions, mode, link]) {
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toBeTruthy();
  }
  fireEvent.change(title, { target: { value: "Screening title" } });
  fireEvent.change(instructions, { target: { value: "Read these instructions." } });
  expect(title.hasAttribute("aria-invalid")).toBe(false);
  await user.selectOptions(type, "Screening");
  expect(mode.hasAttribute("aria-invalid")).toBe(false);
  expect(link.hasAttribute("aria-invalid")).toBe(false);
  await user.click(screen.getByRole("button", { name: "Save Stage 3 Draft" }));
  await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  expect(action.mock.calls[0][1].has("meetingLink")).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("Stage 3 changed.");
  expect((title as HTMLInputElement).value).toBe("Screening title");
  expect((instructions as HTMLTextAreaElement).value).toBe("Read these instructions.");
});
