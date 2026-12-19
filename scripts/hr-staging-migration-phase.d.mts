export declare const STAGING_ADDITIVE_MIGRATIONS: readonly (readonly [string, string])[];
export declare const STAGING_PURGE_MIGRATION: readonly [string, string];
export declare const STAGING_AUTH_ACTIVATION_MIGRATION: readonly [string, string];
export declare const STAGING_RESET_SQL_SHA256: string;
export declare function assertStagingMigrationPhase(phase: string, completedCount: number, pending: readonly { name: string; checksum: string }[]): "maintenance-only" | "apply-additive" | "additive-complete" | "apply-purge" | "apply-auth-activation" | "release-complete";
export declare function isAppliedStagingMigrationPlan(plan: string): boolean;
export declare function assertStagingMigrationFence(phase: string, env: Record<string, string | undefined>): void;
export declare function runStagingMigrationPhase(phase: string, options: { root: string; completedCount: number; pending: readonly { name: string; checksum: string }[] }): Promise<string>;
export declare const STAGING_MIGRATION_SOURCE_ROOT: string;

