import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireRecruitmentRead } from "@/lib/hr/recruitment/stage-access";
import { StageAuthorityError } from "@/lib/hr/recruitment/stage-authority-error";
import { recruitmentEntryUrl, type LegacySearchParams } from "@/lib/hr/recruitment/legacy-entry";

export default async function RecruitmentToolsEntry({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<LegacySearchParams>;
}) {
  const { id } = await params;
  const actor = await requireRecruitmentRead(id).catch(error => {
    if (error instanceof StageAuthorityError || error?.code === "P2025") notFound();
    throw error;
  });
  const application = await prisma.jobApplication.findFirst({
    where: { id, organizationId: actor.organizationId, recruitmentStatus: { not: null } },
    select: { id: true },
  });
  if (!application) notFound();
  // A Location without a fragment allows old #screening, #offers and
  // #case-actions bookmarks to carry their fragment to the matching section.
  redirect(recruitmentEntryUrl(`/hr/recruitment/${encodeURIComponent(id)}`, await searchParams));
}
