import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const path = "src/app/hr/recruitment/[id]/access";
describe("mailbox setup source boundary", () => {
  it("takes signed provider proof without offering an ordinary credential email route", () => {
    const actions = readFileSync(`${path}/actions.ts`, "utf8");
    const page = readFileSync(`${path}/page.tsx`, "utf8");
    expect(actions).toContain('recordVerifiedEmployeeMailbox(');
    expect(actions).toContain('"MAILBOX_VERIFY"');
    expect(actions).toContain('requireFinalizedRecruitmentConversionAuthority(');
    expect(actions).not.toMatch(/temporaryPassword|sendAndRecordEmail/);
    expect(page).toContain('name="signedReceipt"');
    expect(page).not.toContain('type="password"');
  });
});
