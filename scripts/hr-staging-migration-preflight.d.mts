import type { PrismaClient } from '@prisma/client';

export function verifyStagingMigrationCompatibility(prisma: PrismaClient): Promise<void>;
