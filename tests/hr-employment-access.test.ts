import { describe, expect, it } from "vitest";
import { employmentAccessMode, requiredPreparationTaskWhere } from "../src/lib/hr/auth/employment-access";

describe("employee work entitlement", () => {
  it("restricts a pre-hire account to preparation even if it holds a staff grant", () => {
    expect(employmentAccessMode({
      roles: ["EMPLOYEE", "HR_ADMIN"],
      employee: { recruitmentApplicationId: "application", employmentStatus: "READY_FOR_START" },
      activationRecorded: false,
    })).toBe("preparation");
  });

  it("requires a successful activation record for a recruited employee", () => {
    const employee = { recruitmentApplicationId: "application", employmentStatus: "ACTIVE" as const };
    expect(employmentAccessMode({ roles: ["EMPLOYEE"], employee, activationRecorded: false })).toBe("denied");
    expect(employmentAccessMode({ roles: ["EMPLOYEE"], employee, activationRecorded: true })).toBe("operational");
    expect(employmentAccessMode({ roles: ["EMPLOYEE"], employee: { ...employee, employmentStatus: "SUSPENDED" }, activationRecorded: true })).toBe("denied");
  });

  it("preserves operational staff and existing active non-recruitment employees", () => {
    expect(employmentAccessMode({ roles: ["HR_ADMIN"], employee: null, activationRecorded: false })).toBe("operational");
    expect(employmentAccessMode({ roles: ["EMPLOYEE"], employee: null, activationRecorded: false })).toBe("denied");
    expect(employmentAccessMode({
      roles: ["EMPLOYEE"],
      employee: { recruitmentApplicationId: null, employmentStatus: "ON_LEAVE" },
      activationRecorded: false,
    })).toBe("operational");
  });

  it("limits preparation to required own onboarding tasks in the same organization", () => {
    expect(requiredPreparationTaskWhere({ organizationId: "org", employeeId: "employee", userId: "user" })).toMatchObject({
      organizationId: "org",
      assignedUserId: "user",
      ownerType: "EMPLOYEE",
      required: true,
      instance: { employeeId: "employee", organizationId: "org", status: "ACTIVE", type: "ONBOARDING", employee: { organizationId: "org", userId: "user" } },
    });
  });
});
