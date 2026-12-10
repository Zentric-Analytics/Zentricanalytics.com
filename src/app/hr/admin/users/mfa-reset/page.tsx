import { prisma } from "@/lib/prisma";
import { requireRole } from "@/lib/hr/permissions/authorize";
import { resetHrUserMfaAction } from "../actions";

export default async function AdminMfaResetPage() {
  const auth = await requireRole("ADMIN");
  const now = new Date();
  const owner = await prisma.hrFinalHiringOwner.findUnique({ where: { organizationId: auth.user.organizationId }, select: { userId: true } });
  const grants = owner ? await prisma.hrEmployeeAccountGrant.findMany({
    where: {
      organizationId: auth.user.organizationId, actorUserId: auth.user.id, capability: "MFA_RESET",
      revokedAt: null, effectiveFrom: { lte: now }, expiresAt: { gt: now }, targetUserId: { not: null }, approvedById: owner.userId,
    }, select: { targetUserId: true },
  }) : [];
  const userIds = grants.flatMap(grant => grant.targetUserId && grant.targetUserId !== auth.user.id ? [grant.targetUserId] : []);
  const users = await prisma.hrUser.findMany({ where: {
    organizationId: auth.user.organizationId, status: "ACTIVE", mfaEnabled: true, isPrimaryAdmin: false, id: { in: userIds },
  }, orderBy: { email: "asc" } });
  if (!users.length) return <main><h1 className="text-3xl font-bold">Emergency MFA reset</h1><p>No current identity-recovery authorization matches an eligible account.</p></main>;
  return <main><h1 className="text-3xl font-bold">Emergency MFA reset</h1><p className="mt-2 text-slate-600">Use only after identity verification. The reset is audited and revokes every target session.</p><section className="mt-6 max-w-xl rounded-2xl bg-white p-5"><form action={resetHrUserMfaAction} className="grid gap-3"><select className="input" name="userId" required><option value="">Select MFA-enabled user</option>{users.map((user) => <option value={user.id} key={user.id}>{user.email}</option>)}</select><textarea className="input" name="reason" placeholder="Identity verification and reset reason" required /><button className="btn btn-primary">Reset MFA and revoke sessions</button></form></section></main>;
}
