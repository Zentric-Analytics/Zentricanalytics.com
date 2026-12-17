import { HrAdminFrame } from "@/components/HrAdminFrame";
import { requireAnyRole } from "@/lib/hr/permissions/authorize";
import { HR_ADMIN_WORKSPACE_ROLES } from "@/lib/hr/permissions/catalog";

export default async function HrAdminLayout({ children }: { children: React.ReactNode }) {
  const auth = await requireAnyRole([...HR_ADMIN_WORKSPACE_ROLES]);
  return <HrAdminFrame auth={auth}>{children}</HrAdminFrame>;
}
