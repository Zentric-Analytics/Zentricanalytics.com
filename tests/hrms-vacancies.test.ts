import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { careersVacancyQuery, publicSalaryLabel } from "@/app/careers/public-vacancy";
import { vacancyInput } from "../src/lib/hr/recruitment/vacancies";

const valid = {
  title: "Senior Data Engineer",
  departmentId: "cm1234567890123456789012",
  hiringTeamId: "cm1234567890123456789013",
  responsibleHrTeamId: "cm1234567890123456789014",
  responsibleHrUserId: "cm1234567890123456789016",
  vacancyOwnerId: "cm1234567890123456789015",
  employmentType: "FULL_TIME",
  workMode: "HYBRID",
  numberOfOpenings: 2,
  description: "Design and operate reliable data products and platform services for enterprise analytics teams.",
  responsibilities: "Build pipelines\nReview architecture",
  minimumQualifications: "Five years experience",
  preferredQualifications: "Cloud certification",
  requiredDocuments: "CV\nQualification evidence",
  screeningQuestions: "Describe a reliable pipeline.",
  currency: "ngn",
  publicSalary: false,
};

describe("governed vacancy input", () => {
  it("normalizes structured public fields", () => {
    const result = vacancyInput.parse({
      ...valid,
      departmentId: "",
      opensAt: "",
      applicationDeadline: "",
      scheduledPublishAt: "",
    });
    expect(result.currency).toBe("NGN");
    expect(result.responsibilities).toEqual(["Build pipelines", "Review architecture"]);
    expect(result.opensAt).toBeUndefined();
    expect(result.applicationDeadline).toBeUndefined();
    expect(result.scheduledPublishAt).toBeUndefined();
  });

  it("treats optional blank salary fields as absent rather than zero", () => {
    const value = vacancyInput.parse({ ...valid, departmentId: "", salaryMinimum: "100", salaryMaximum: "" });
    expect(value.salaryMinimum).toBe(100);
    expect(value.salaryMaximum).toBeUndefined();
  });

  it("requires department and reusable position together while allowing legacy vacancies", () => {
    expect(() => vacancyInput.parse({ ...valid, departmentId: "", jobPositionId: "position" })).toThrow(/Choose both/);
    expect(vacancyInput.parse({ ...valid, departmentId: "", jobPositionId: "" }).title).toBe("Senior Data Engineer");
    const placementFields = fs.readFileSync(path.join(process.cwd(), "src/app/hr/admin/vacancies/VacancyOrganizationFields.tsx"), "utf8");
    expect(placementFields).toContain("required={options.length > 0}");
  });

  it("rejects invalid date and salary ranges", () => {
    expect(() => vacancyInput.parse({
      ...valid,
      opensAt: "2026-08-10T00:00:00Z",
      applicationDeadline: "2026-08-01T00:00:00Z",
      salaryMinimum: 100,
      salaryMaximum: 50,
    })).toThrow();
  });
});

describe("public vacancy projection", () => {
  it("submits the enum value while presenting a readable employment-type label", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/app/hr/admin/vacancies/page.tsx"), "utf8");
    expect(source).toContain("<option value={item} key={item}>{item.replaceAll");
  });

  it("renders vacancy authorization failures inline", () => {
    const form = fs.readFileSync(path.join(process.cwd(), "src/app/hr/admin/vacancies/VacancyTransitionForm.tsx"), "utf8");
    const actions = fs.readFileSync(path.join(process.cwd(), "src/app/hr/admin/vacancies/actions.ts"), "utf8");
    const domain = fs.readFileSync(path.join(process.cwd(), "src/lib/hr/recruitment/vacancies.ts"), "utf8");
    expect(form).toContain("useActionState");
    expect(form).toContain('role={state.status === "error" ? "alert" : "status"}');
    expect(actions).toContain("transitionVacancyWithStateAction");
    expect(domain).toContain("canApproveReviewedVacancy");
  });

  it("uses an explicit safe select and does not expose internal routing or approval records", () => {
    const projection = careersVacancyQuery.select;
    expect(projection.publicSalary).toBe(true);
    expect(Object.keys(projection)).not.toContainEqual(expect.stringMatching(/^(approval|approvals|history|vacancyOwner|createdBy|updatedBy|hiringTeam|responsibleHrUser|screeningQuestions)$/));
    expect(careersVacancyQuery).not.toHaveProperty("include");
  });

  it("only displays published salary amounts and distinguishes a single bound from a range", () => {
    const salary = { currency: "NGN", publicSalary: true, salaryMinimum: new Prisma.Decimal(0), salaryMaximum: new Prisma.Decimal("9007199254740993.75") };
    expect(publicSalaryLabel({ ...salary, publicSalary: false })).toBeNull();
    expect(publicSalaryLabel(salary)).toBe("NGN 0–9,007,199,254,740,993.75");
    expect(publicSalaryLabel({ ...salary, salaryMinimum: null })).toBe("Up to NGN 9,007,199,254,740,993.75");
    expect(publicSalaryLabel({ ...salary, salaryMaximum: null })).toBe("From NGN 0");
    expect(publicSalaryLabel({ ...salary, salaryMaximum: salary.salaryMinimum })).toBe("NGN 0");
    expect(publicSalaryLabel({ ...salary, salaryMinimum: null, salaryMaximum: null })).toBeNull();
  });
});
