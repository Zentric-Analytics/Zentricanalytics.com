type Environment = Record<string, string | undefined>;
export function permitsSyntheticScanCallback(env: Environment = process.env) {
  const environment = String(env.APP_ENV ?? '').trim().toLowerCase();
  return ['test', 'development'].includes(environment) && env.RENDER !== 'true' && !env.RENDER_SERVICE_ID;
}
export function assertManagedScannerConfiguration(env: Environment = process.env) {
  if (env.MALWARE_SCANNER_PROVIDER !== 'aws-guardduty-s3' || !/^\d{12}$/.test(env.AWS_ACCOUNT_ID ?? '') || !env.OBJECT_STORAGE_REGION?.trim()) {
    throw new Error('Managed scanner provider, account and region must be configured.');
  }
}
