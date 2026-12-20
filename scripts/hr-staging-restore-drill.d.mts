export function restoreRunKind(now: Date, backupId: string | undefined, env: Record<string, string | undefined>): "initial" | "quarterly";
export function isQuarterlyRestoreDate(value: string | Date): boolean;
export function isAnnualDisasterRecoveryDate(value: string | Date): boolean;
export function runStagingRestoreDrill(options: {
  client: unknown;
  bucket: string;
  objectKey: string;
  manifest: Record<string, unknown>;
  env?: Record<string, string | undefined>;
  now?: Date;
}): Promise<{ evidenceKey: string; durationMs: number; backupId: string } | null>;
