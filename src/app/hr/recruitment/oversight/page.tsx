import { redirect } from "next/navigation";
import { recruitmentOversight } from "@/lib/hr/recruitment/stage-access";
import { recruitmentEntryUrl, type LegacySearchParams } from "@/lib/hr/recruitment/legacy-entry";

export default async function RecruitmentOversightEntry({ searchParams }: { searchParams: Promise<LegacySearchParams> }) {
  await recruitmentOversight();
  redirect(recruitmentEntryUrl("/hr/recruitment", await searchParams));
}
