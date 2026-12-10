import { forbidden } from "next/navigation";
import { HrPortalShell } from "@/components/HrPortalShell";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
const links: Array<[string, string]> = [["Dashboard", "/hr/employee"], ["My Profile", "/hr/employee/profile"], ["My compensation", "/hr/employee/compensation"], ["Performance & Career", "/hr/employee/performance"], ["My Tasks", "/hr/employee/tasks"], ["My Approvals", "/hr/employee/approvals"], ["My Leave", "/hr/employee/leave"], ["My Time", "/hr/employee/time"], ["My Payslips", "/hr/employee/payslips"], ["My Documents", "/hr/employee/documents"], ["My Assets", "/hr/employee/assets"], ["Notifications", "/hr/employee/notifications"], ["Security", "/hr/security"]];
const preparationLinks: Array<[string, string]> = [["Required onboarding", "/hr/employee/tasks"], ["Security", "/hr/security"]];

export default async function EmployeeLayout({ children }: { children: React.ReactNode }) {
  const auth = await requireAuthenticatedUser({ allowEmployeePreparation: true });
  if (!auth.user.employee) forbidden();
  const preparing = auth.accessMode === "preparation";
  return <HrPortalShell title={preparing ? "Employee preparation" : "Employee self-service"} email={auth.user.email} links={preparing ? preparationLinks : links}>{children}</HrPortalShell>;
}
