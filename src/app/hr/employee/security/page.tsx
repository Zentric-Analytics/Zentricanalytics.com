import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";

export default async function EmployeeSecurityPage() {
  await requireAuthenticatedUser({ allowEmployeePreparation: true, allowMfaEnrollment: true });
  redirect("/hr/security");
}
