import type { HrEmploymentStatus, HrRoleKey } from "@prisma/client";

const operationalStatuses = new Set<HrEmploymentStatus>(["ACTIVE", "ON_LEAVE", "NOTICE_PERIOD"]);
const preparationStatuses: HrEmploymentStatus[] = ["PRE_HIRE", "READY_FOR_START", "ONBOARDING"];

export function employmentAccessMode(input: {
  roles: readonly HrRoleKey[];
  employee: { employmentStatus: HrEmploymentStatus; recruitmentApplicationId: string | null } | null;
  activationRecorded: boolean;
}): "operational" | "preparation" | "denied" {
  if (!input.employee) return input.roles.some(role => role !== "EMPLOYEE") ? "operational" : "denied";
  if (preparationStatuses.includes(input.employee.employmentStatus)) return "preparation";
  if (!operationalStatuses.has(input.employee.employmentStatus)) return "denied";
  return !input.employee.recruitmentApplicationId || input.activationRecorded ? "operational" : "denied";
}
