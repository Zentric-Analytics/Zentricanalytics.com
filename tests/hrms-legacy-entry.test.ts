import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));
import List from "../src/app/admin/applications/page";
import Detail from "../src/app/admin/applications/[id]/page";
import Archive from "../src/app/admin/applications/deleted/page";
import Diagnostics from "../src/app/admin/tracking-diagnostics/page";
import { recruitmentEntryUrl } from "../src/lib/hr/recruitment/legacy-entry";

describe("single HRMS recruitment entry", () => {
  it("preserves supported list filters and feedback through the oversight redirect", async () => {
    await expect(List({ searchParams: Promise.resolve({ success: "saved", stage: "8", q: "Test Name" }) }))
      .rejects.toThrow("REDIRECT:/hr/recruitment/oversight?success=saved&q=Test+Name&stage=8");
  });

  it.each([[Archive, "/hr/recruitment/archive"], [Diagnostics, "/hr/recruitment/diagnostics"]] as const)(
    "redirects without forwarding unrelated parameters", async (page, target) => {
      await expect(page({ searchParams: Promise.resolve({ success: "saved", stage: "8", next: "https://outside.test" }) }))
        .rejects.toThrow(`REDIRECT:${target}?success=saved`);
    },
  );

  it("preserves the application identity and safely encodes its path", async () => {
    await expect(Detail({ params: Promise.resolve({ id: "test/id" }), searchParams: Promise.resolve({ warning: "email_failed" }) }))
      .rejects.toThrow("REDIRECT:/hr/recruitment/test%2Fid?warning=email_failed");
  });

  it("maps stage and interview, assessment or offer context to in-case fragments", () => {
    const path = "/hr/recruitment/case-1";
    expect(recruitmentEntryUrl(path, { stage: "5", stage5Edit: "1" })).toBe(`${path}?stage5Edit=1#stage-5`);
    expect(recruitmentEntryUrl(path, { interviewId: "interview-123" })).toBe(`${path}#interview-interview-123`);
    expect(recruitmentEntryUrl(path, { assessmentId: "assessment-123" })).toBe(`${path}#assessment-assessment-123`);
    expect(recruitmentEntryUrl(path, { offerId: "offer-123" })).toBe(`${path}#offer-offer-123`);
    expect(recruitmentEntryUrl(path, { offerId: "../offer", next: "https://outside.test" })).toBe(path);
  });

  it("retains scoped authorization in redirects and renderers", () => {
    expect(readFileSync("src/app/hr/recruitment/[id]/page.tsx", "utf8")).toContain("await requireRecruitmentRead(id)");
    expect(readFileSync("src/app/hr/recruitment/[id]/tools/page.tsx", "utf8")).toContain("requireRecruitmentRead(id)");
    expect(readFileSync("src/app/hr/recruitment/oversight/page.tsx", "utf8")).toContain("await recruitmentOversight()");
    for (const file of ["src/app/admin/applications/RecruitmentList.tsx", "src/app/admin/applications/deleted/RecruitmentArchive.tsx", "src/app/admin/tracking-diagnostics/RecruitmentDiagnostics.tsx"]) {
      expect(readFileSync(file, "utf8")).toContain("await recruitmentOversight()");
    }
  });
});
