import { redirect } from "next/navigation";
import { requireAnyPermission } from "@/lib/hr/permissions/authorize";

export default async function RecruitmentEntry() {
  await requireAnyPermission(["application.view", "handover.view", "recruitment.admin"]);
  redirect("/hr/recruitment#pre-hire");
}
