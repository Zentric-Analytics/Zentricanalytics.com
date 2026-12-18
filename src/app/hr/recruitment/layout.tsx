import { HrAdminFrame } from "@/components/HrAdminFrame";
import { requireAuthenticatedUser } from "@/lib/hr/permissions/authorize";
import { HR_ADMIN_WORKSPACE_ROLES } from "@/lib/hr/permissions/catalog";

export default async function RecruitmentLayout({ children }: { children: React.ReactNode }) {
  const auth = await requireAuthenticatedUser();
  const isAdministrator = auth.roles.some(role => HR_ADMIN_WORKSPACE_ROLES.includes(role));
  return <HrAdminFrame auth={auth} recruitmentOnly={!isAdministrator}>{children}</HrAdminFrame>;
}
