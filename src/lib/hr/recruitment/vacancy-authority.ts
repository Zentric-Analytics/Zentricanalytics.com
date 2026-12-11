import { isPrimaryAdministrator } from "../permissions/primary-admin";

export type VacancyAuthority = {
  id: string;
  isPrimaryAdmin: boolean;
  roles: readonly string[];
};

export function canApproveReviewedVacancy(creator: VacancyAuthority, approver: VacancyAuthority): boolean {
  if (isPrimaryAdministrator(creator)) return approver.id === creator.id && isPrimaryAdministrator(approver);
  // Authorized ADMIN and HR_ADMIN creators may approve their own vacancy.
  // The server action independently requires the vacancy.approve permission.
  if (creator.id === approver.id) return creator.roles.includes("ADMIN") || creator.roles.includes("HR_ADMIN");
  if (creator.roles.includes("ADMIN")) return isPrimaryAdministrator(approver) || approver.roles.includes("HR_ADMIN");
  if (creator.roles.includes("HR_ADMIN")) return approver.roles.includes("ADMIN");
  return false;
}
