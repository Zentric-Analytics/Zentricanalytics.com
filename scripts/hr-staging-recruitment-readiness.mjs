/** Non-blocking, tenant-scoped deployment evidence. No account or candidate identifiers are reported. */
export async function reportStagingRecruitmentConfiguration(prisma, report) {
  try {
    const snapshot = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const organization = await tx.hrOrganization.findUnique({ where: { slug: "zentric-analytics" }, select: { id: true } });
      if (!organization) return { organizationFound: false };
      const organizationId = organization.id;
      const now = new Date();
      const [owner, eligiblePrimaryAdministrators, policies] = await Promise.all([
        tx.hrFinalHiringOwner.findUnique({ where: { organizationId }, select: { userId: true, revision: true } }),
        tx.hrUser.count({
          where: { organizationId, isPrimaryAdmin: true, status: "ACTIVE", deletedAt: null, mfaEnabled: true,
            mfaSecretEncrypted: { not: null }, roles: { some: { revokedAt: null, role: { organizationId, key: "ADMIN",
              permissions: { some: { permission: { organizationId, key: "settings.manage" } } } } } } },
        }),
        tx.hrEmploymentStartPolicy.findMany({ where: { organizationId }, select: {
          approvedById: true, approvedAt: true, effectiveFrom: true, effectiveTo: true, revision: true, timezone: true,
          worksite: { select: { organizationId: true, timezone: true, status: true, code: true } },
        } }),
      ]);
      const effective = policies.filter(policy => policy.approvedAt <= now && policy.effectiveFrom <= now &&
        (!policy.effectiveTo || policy.effectiveTo > now));
      return {
        organizationFound: true, ownerConfigured: Boolean(owner), ownerRevision: owner?.revision ?? null,
        eligiblePrimaryAdministrators, policyCount: policies.length, effectivePolicyCount: effective.length,
        currentOwnerPolicyCount: effective.filter(policy => policy.approvedById === owner?.userId).length,
        policies: policies.filter(policy => policy.worksite.organizationId === organizationId).slice(0, 15).map(policy => ({
          worksiteCode: policy.worksite.code, revision: policy.revision, effective: effective.includes(policy),
          ownerApproved: policy.approvedById === owner?.userId, timezoneMatches: policy.timezone === policy.worksite.timezone,
          activeWorksite: policy.worksite.status === "ACTIVE",
        })),
      };
    }, { isolationLevel: "RepeatableRead", timeout: 8000 });
    report("INFO staging recruitment configuration " + JSON.stringify(snapshot));
  } catch {
    report("INFO staging recruitment configuration could not be verified.");
  }
}
