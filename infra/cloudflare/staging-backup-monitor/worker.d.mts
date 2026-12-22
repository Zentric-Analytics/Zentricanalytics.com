export function checkStagingBackupHealth(
  env: { BACKUP_BUCKET: any; RETENTION_VERIFIER: { fetch: typeof fetch }; EVIDENCE_WRITER: { fetch: typeof fetch }; EVIDENCE_STATUS_SECRET: string; BACKUP_BUCKET_NAME?: string; BACKUP_CLOUDFLARE_ACCOUNT_ID?: string; RETENTION_CHECK_SECRET?: string; RESEND_API_KEY?: string; BACKUP_ALERT_FROM?: string; BACKUP_ALERT_TO?: string },
  options?: { now?: Date; fetchImpl?: typeof fetch; logger?: Pick<Console, "info" | "error"> },
): Promise<{ status: string; date?: string; issueCodes?: string[] }>;
export const checkStagingDailyBackup: typeof checkStagingBackupHealth;
declare const worker: { scheduled(controller: unknown, env: unknown, context: unknown): Promise<void> };
export default worker;
