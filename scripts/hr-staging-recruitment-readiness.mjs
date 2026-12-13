/** Non-blocking, tenant-scoped deployment evidence. No account or candidate identifiers are reported. */
export async function reportStagingRecruitmentConfiguration(prisma, report) {
  try {
    const snapshot = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const organization = await tx.hrOrganization.findUnique({ where: { slug: "zentric-analytics" }, select: { id: true } });
      if (!organization) return { organizationFound: false };
      const organizationId = organization.id;
      const eligiblePrimaryAdministrators = await tx.hrUser.count({
        where: { organizationId, isPrimaryAdmin: true, status: "ACTIVE", deletedAt: null, mfaEnabled: true,
          mfaSecretEncrypted: { not: null }, roles: { some: { revokedAt: null, role: { organizationId, key: "ADMIN",
            permissions: { some: { permission: { organizationId, key: "recruitment.admin" } } } } } } },
      });
      return { organizationFound: true, eligiblePrimaryAdministrators };
    }, { isolationLevel: "RepeatableRead", timeout: 8000 });
    report("INFO staging recruitment configuration " + JSON.stringify(snapshot));
  } catch {
    report("INFO staging recruitment configuration could not be verified.");
  }
}
