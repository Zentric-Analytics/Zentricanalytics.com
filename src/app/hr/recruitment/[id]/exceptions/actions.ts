'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requireAuthenticatedUser } from '@/lib/hr/permissions/authorize';
import { permitReapplication, reopenGovernedAppeal, revokeReapplication } from '@/lib/hr/recruitment/recruitment-exceptions';
import { prisma } from '@/lib/prisma';

const identifier = z.string().cuid();
const reason = z.string().trim().min(3).max(500);
const inputSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('GRANT_REAPPLICATION'), applicationId: identifier, intendedVacancyId: identifier,
    expectedVersion: z.coerce.number().int().positive(), reason,
    expiresAt: z.iso.datetime().transform(value => new Date(value)) }),
  z.object({ operation: z.literal('REVOKE_REAPPLICATION'), applicationId: identifier, grantId: identifier }),
  z.object({ operation: z.literal('REOPEN_APPEAL'), applicationId: identifier, exceptionId: identifier, decisionReason: reason }),
]);

export async function reviewRecruitmentException(formData: FormData) {
  const actor = await requireAuthenticatedUser();
  const input = inputSchema.safeParse(Object.fromEntries(formData));
  if (!input.success) {
    const id = identifier.safeParse(formData.get('applicationId'));
    redirect(id.success ? `/hr/recruitment/${id.data}/exceptions?result=held` : '/hr/recruitment');
  }
  const route = `/hr/recruitment/${input.data.applicationId}/exceptions`;
  const context = { actorUserId: actor.user.id, organizationId: actor.user.organizationId, applicationId: input.data.applicationId };
  const decision = input.data;
  try {
    await prisma.$transaction(async tx => {
      if (decision.operation === 'GRANT_REAPPLICATION') await permitReapplication(tx, { ...decision, ...context });
      else if (decision.operation === 'REVOKE_REAPPLICATION') await revokeReapplication(tx, { ...decision, ...context });
      else await reopenGovernedAppeal(tx, { ...decision, ...context });
    }, { isolationLevel: 'Serializable' });
  } catch {
    redirect(`${route}?result=held`);
  }
  revalidatePath(route);
  redirect(`${route}?result=recorded`);
}
