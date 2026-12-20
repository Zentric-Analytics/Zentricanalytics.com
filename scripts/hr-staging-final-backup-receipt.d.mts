export function verifyStagingFinalBackupReceipt(
  env?: Record<string, string | undefined>,
  options?: { client?: unknown; fetchImpl?: typeof fetch; now?: Date },
): Promise<{ backupId: string; receiptKey: string; objectKey: string; sha256: string; bytes: number; createdAt: string; releaseSourceSha: string; retentionEvidenceSha256: string }>;
