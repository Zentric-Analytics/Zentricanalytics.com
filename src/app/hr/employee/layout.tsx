import { forbidden } from "next/navigation";
import { HrPortalShell } from "@/components/HrPortalShell";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
const links: Array<[string, string]> = [["Dashboard", "/hr/employee"], ["My Profile", "/hr/employee/profile"],
  ["My Documents", "/hr/employee/documents"], ["Notifications", "/hr/employee/notifications"], ["Security", "/hr/security"]];
const preparationLinks: Array<[string, string]> = [["Security", "/hr/security"]];

export default async function EmployeeLayout({ children }: { children: React.ReactNode }) {
  const auth = await requireAuthenticatedUser({ allowEmployeePreparation: true });
  if (!auth.user.employee) forbidden();
  const preparing = auth.accessMode === "preparation";
  return <HrPortalShell title={preparing ? "Employee preparation" : "Employee self-service"} email={auth.user.email} links={preparing ? preparationLinks : links}>{children}</HrPortalShell>;
}
