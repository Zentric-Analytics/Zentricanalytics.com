import type { HrRoleKey } from "@prisma/client";

export const HR_PERMISSIONS = [
  "user.create", "user.read", "user.update", "user.suspend", "user.invite", "user.role.assign", "user.role.revoke",
  "employee.create", "employee.read_all", "employee.read_assigned", "employee.read_self", "employee.update", "employee.update_self",
  "employee.profile_change.request", "employee.profile_change.review", "workforce_event.create", "workforce_event.review", "workforce_event.apply", "workforce_event.read_self", "workforce_event.read_team",
  "assignment.create", "assignment.update", "assignment.end", "assignment.override",
  "supervisor.assign", "supervisor.revoke", "supervisor.read_team", "supervisor.review_assigned",
  "leave.request", "leave.read_self", "leave.read_all", "leave.review_assigned", "leave.approve", "leave.override", "leave.policy.manage",
  "time.capture_self", "time.read_self", "time.read_team", "time.read_all", "time.schedule.manage", "time.policy.manage", "time.correction.request", "time.correction.review", "time.timesheet.submit", "time.timesheet.approve", "time.period.lock", "time.authoritative.read", "time.authoritative.export",
  "document.upload", "document.read_self", "document.read_employee", "document.read_sensitive", "document.update", "document.archive",
  "workflow.create", "workflow.assign", "workflow.review", "workflow.task.complete", "workflow.override",
  "hiring_team.manage", "hiring_team.create", "hiring_team.view", "hiring_team.update", "hiring_team.manage_members", "hiring_team.manage_permissions", "hiring_team.deactivate",
  "vacancy.create", "vacancy.view", "vacancy.edit", "vacancy.submit", "vacancy.approve", "vacancy.publish", "vacancy.pause", "vacancy.close", "vacancy.cancel", "vacancy.fill", "vacancy.reassign",
  "application.view", "application.review", "application.request_information", "application.shortlist", "application.reject", "application.hold",
  "interview.schedule", "interview.reschedule", "interview.cancel", "interview.feedback.submit", "interview.feedback.view",
  "assessment.create", "assessment.evaluate",
  "offer.create", "offer.edit", "offer.submit", "offer.approve", "offer.issue", "offer.cancel",
  "handover.view", "handover.review", "handover.request_information", "handover.return", "handover.approve", "handover.cancel",
  "document.verify", "document.reject", "document.request_replacement",
  "employee.prehire.create", "employee.activate", "onboarding.view", "onboarding.manage", "onboarding.complete_task", "onboarding.override", "recruitment.admin",
  "report.read", "report.export", "audit.read", "settings.manage",
] as const;

export type HrPermissionKey = (typeof HR_PERMISSIONS)[number];

export const HR_ASSIGNABLE_ROLES = ["ADMIN", "HR_ADMIN", "EMPLOYEE", "AUDITOR"] as const satisfies readonly HrRoleKey[];

export function isRetainedHrRole(role: HrRoleKey): role is (typeof HR_ASSIGNABLE_ROLES)[number] {
  return HR_ASSIGNABLE_ROLES.some((key) => key === role);
}

const retainedPermissions = new Set<string>(HR_PERMISSIONS);
export function isRetainedHrPermission(key: string): key is HrPermissionKey {
  return retainedPermissions.has(key);
}

export const HR_ADMIN_WORKSPACE_ROLES: readonly HrRoleKey[] = HR_ASSIGNABLE_ROLES.filter((role) => role !== "EMPLOYEE" && role !== "AUDITOR");
export const HR_PRIVILEGED_MFA_ROLES: readonly HrRoleKey[] = HR_ASSIGNABLE_ROLES.filter((role) => role !== "EMPLOYEE");

const rolePermissions: Record<(typeof HR_ASSIGNABLE_ROLES)[number], readonly HrPermissionKey[]> = {
  ADMIN: HR_PERMISSIONS,
  HR_ADMIN: HR_PERMISSIONS.filter((permission) => !["user.role.assign", "user.role.revoke", "settings.manage"].includes(permission)),
  EMPLOYEE: ["employee.read_self", "employee.update_self", "employee.profile_change.request", "workforce_event.read_self",
    "leave.request", "leave.read_self", "time.capture_self", "time.read_self", "time.correction.request",
    "time.timesheet.submit", "document.read_self", "workflow.task.complete"],
  AUDITOR: ["audit.read", "report.read"],
};

export function permissionsForRole(role: HrRoleKey) {
  return isRetainedHrRole(role) ? rolePermissions[role] : [];
}

export function canAssignRole(actorRoles: HrRoleKey[], targetRole: HrRoleKey) {
  if (actorRoles.includes("ADMIN")) return isRetainedHrRole(targetRole);
  if (actorRoles.includes("HR_ADMIN")) return targetRole === "EMPLOYEE";
  return false;
}
