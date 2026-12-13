import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { HR_ADMIN_WORKSPACE_ROLES } from "@/lib/hr/permissions/catalog";

export default async function HrHome() {
  const auth = await requireAuthenticatedUser({ allowEmployeePreparation: true });
  if (auth.accessMode === "preparation") redirect("/hr/security");
  if (auth.roles.some((role) => HR_ADMIN_WORKSPACE_ROLES.includes(role))) redirect("/hr/admin/dashboard");
  if (auth.roles.includes("AUDITOR")) redirect("/hr/auditor");
  redirect("/hr/employee");
}
