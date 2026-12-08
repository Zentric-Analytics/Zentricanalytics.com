import type { PrismaClient } from '@prisma/client';
export function parseRecruitmentCutoverManifest(value: string): { migrationRole: string; runtimeRole: string; legacyWriterRoles: string[]; releaseRef: string; approvalRef: string };
export function verifyRecruitmentReleaseSafety(prisma: PrismaClient, env?: Record<string, string | undefined>, runtimePrisma?: PrismaClient): Promise<{ inspectedReferenceColumns: number; pendingCutover: boolean; fenceVerified?: boolean; releaseRef?: string; approvalRef?: string }>;
export function verifyStagingRecruitmentHistory(prisma: PrismaClient): Promise<{ inspectedReferenceColumns: number; pendingCutover: boolean }>;
