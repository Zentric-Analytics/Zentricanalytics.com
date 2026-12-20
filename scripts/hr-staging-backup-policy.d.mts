export const stagingArchiveRetention: Readonly<{ dailyDays: 30; weeklyDays: 90; monthlyCalendarMonths: 12 }>;
export function stagingArchiveClassesForDate(value: string | Date): Array<"daily" | "weekly" | "monthly">;
export function stagingArchiveExpiresAt(value: string | Date, archiveClass: string): string | null;
export function stagingArchiveLifecycleExpiresAt(value: string | Date, archiveClass: string): string | null;
export function stagingArchiveObjectKey(archiveClass: string, createdAt: string | Date, fileName: string): string;
export function validateStagingArchiveTarget(env: Record<string, string | undefined>): { databaseHost: string; databaseName: string; bucket: string; keyReference: string; accountId: string };
export function retentionRulePlan(prefix?: string): Array<{ archiveClass: "daily" | "weekly" | "monthly" | "pre-migration"; prefix: string; lockDays: number | null; expireDays: number | null }>;
export function readAndVerifyStagingRetention(options: { accountId: string; bucket: string; token: string; fetchImpl?: typeof fetch }): Promise<{ sha256: string; evidence: Record<string, unknown> }>;
export const stagingArchiveDayMs: number;
