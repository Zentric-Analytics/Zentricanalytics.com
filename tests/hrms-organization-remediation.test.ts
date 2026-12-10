import { describe, expect, it } from "vitest";
import { positionInput } from "../src/lib/hr/core/invariants";
import { parseOrganizationCsv } from "../src/lib/hr/organization/import";
import { gradeFields } from "../src/lib/hr/organization/record-input";

describe("organizational salary and CSV inputs", () => {
  const grade = { code: " x-1 ", name: "Grade 1", currency: "ngn", level: "1" };
  it("preserves unset and explicit zero amounts in direct and imported grades", () => {
    expect(gradeFields.parse({ ...grade, minimumSalary: " ", midpointSalary: "0", maximumSalary: "5.20" })).toMatchObject({
      code: "X-1", currency: "NGN", minimumSalary: undefined, midpointSalary: "0", maximumSalary: "5.20",
    });
    const [row] = parseOrganizationCsv("grade", "code,name,currency,level,minimumSalary,midpointSalary,maximumSalary\n x-1,Grade 1,ngn,1,,0,5.20");
    expect(row.normalized).toMatchObject({ code: "X-1", minimumSalary: undefined, midpointSalary: "0", maximumSalary: "5.20" });
  });

  it("accepts a single salary endpoint and compares populated endpoints without losing cents", () => {
    expect(gradeFields.parse({ ...grade, minimumSalary: "100", maximumSalary: "" }).minimumSalary).toBe("100");
    expect(gradeFields.safeParse({ ...grade, minimumSalary: "1234567890123456.02", maximumSalary: "1234567890123456.01" }).success).toBe(false);
    expect(gradeFields.safeParse({ ...grade, minimumSalary: "-1" }).success).toBe(false);
    expect(gradeFields.safeParse({ ...grade, minimumSalary: "1.001" }).success).toBe(false);
  });

  it("validates a position with a blank endpoint and explicit zero", () => {
    const input = { code: "P1", title: "Position 1", departmentId: "cm12345678901234567890123", currency: "NGN", salaryBandMinimum: "", salaryBandMaximum: "0" };
    expect(positionInput.parse(input)).toMatchObject({ salaryBandMinimum: undefined, salaryBandMaximum: "0" });
  });

  it("preserves CSV row locations and rejects malformed quoting and duplicate headers", () => {
    const rows = parseOrganizationCsv("job-family", 'code,name\nXF,"Quoted\nname"\nYC,Another name');
    expect(rows.map(row => [row.rowNumber, row.valid])).toEqual([[2, true], [4, true]]);
    expect(() => parseOrganizationCsv("job-family", 'code,name\nXF,"Unclosed')).toThrow("Unclosed");
    expect(() => parseOrganizationCsv("job-family", "code,code\nXF,Test")).toThrow("unique");
  });
});
