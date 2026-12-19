import type { PrismaClient } from '@prisma/client';

export function verifyStagingMigrationCompatibility(prisma: PrismaClient): Promise<void>;
export function verifyStagingAuthenticationActivationCompatibility(prisma: PrismaClient): Promise<void>;

export function assertStagingOnlineMigrations(
  pending: readonly { name: string; checksum: string }[],
  reviewed?: Readonly<Record<string, string>>,
): void;
