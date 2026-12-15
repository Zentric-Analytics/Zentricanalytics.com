// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Stage8ChecklistControls,
  stage8ChecklistDeclarationKeys,
} from "../src/app/admin/applications/[id]/Stage8ChecklistControls";

function ChecklistForm({
  ready,
  action,
}: {
  ready: boolean;
  action: (formData: FormData) => void | Promise<void>;
}) {
  const [submissions, setSubmissions] = useState(0);
  return (
    <form
      action={async (formData) => {
        setSubmissions((count) => count + 1);
        await action(formData);
      }}
    >
      <Stage8ChecklistControls ready={ready} />
      <output aria-label="Submission count">{submissions}</output>
    </form>
  );
}

describe("Stage 8 final HR checklist controls", () => {
  afterEach(cleanup);

  it("updates all declarations independently through real rapid checkbox interactions", async () => {
    const user = userEvent.setup();
    const action = vi.fn();
    render(<ChecklistForm ready action={action} />);

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(19);
    const finalize = screen.getByRole("button", { name: "Finalize Stage 8 and mark hired" });
    expect((finalize as HTMLButtonElement).disabled).toBe(true);

    await user.click(checkboxes[0]);
    await user.click(checkboxes[1]);
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
    expect((checkboxes[1] as HTMLInputElement).checked).toBe(true);

    for (const checkbox of checkboxes.slice(2)) {
      await user.click(checkbox);
    }
    expect(checkboxes.every((checkbox) => (checkbox as HTMLInputElement).checked)).toBe(true);
    expect((finalize as HTMLButtonElement).disabled).toBe(false);

    // Dispatch successive native click events without yielding between them.
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[2]);
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(false);
    expect((checkboxes[1] as HTMLInputElement).checked).toBe(true);
    expect((checkboxes[2] as HTMLInputElement).checked).toBe(false);
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[2]);
    expect(checkboxes.every((checkbox) => (checkbox as HTMLInputElement).checked)).toBe(true);
    expect((finalize as HTMLButtonElement).disabled).toBe(false);

    expect(action).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Submission count").textContent).toBe("0");
    expect(stage8ChecklistDeclarationKeys).toHaveLength(19);
  });

  it("keeps final approval gated by system readiness and blocks duplicate pending submissions", async () => {
    const user = userEvent.setup();
    let releaseAction: (() => void) | undefined;
    const action = vi.fn(
      () => new Promise<void>((resolve) => {
        releaseAction = resolve;
      }),
    );
    const view = render(<ChecklistForm ready={false} action={action} />);
    const checkboxes = screen.getAllByRole("checkbox");
    for (const checkbox of checkboxes) {
      await user.click(checkbox);
    }

    let finalize = screen.getByRole("button", { name: "Finalize Stage 8 and mark hired" });
    expect((finalize as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<ChecklistForm ready action={action} />);
    finalize = screen.getByRole("button", { name: "Finalize Stage 8 and mark hired" });
    expect((finalize as HTMLButtonElement).disabled).toBe(false);

    await user.click(finalize);
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    finalize = screen.getByRole("button", { name: "Recording final decision…" });
    expect((finalize as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(finalize);
    expect(action).toHaveBeenCalledTimes(1);

    releaseAction?.();
    await waitFor(() => {
      expect((screen.getByRole("button", { name: "Finalize Stage 8 and mark hired" }) as HTMLButtonElement).disabled).toBe(false);
    });
  });
});
