export type RuntimeEmailPolicy = Readonly<{
 decision: 'ALLOW'|'HOLD'|'CONFIGURATION_BLOCKED'|'INVALID_RECIPIENT'|'SIMULATED';
 reasonCode: string;
}>;
export function evaluateRuntimeEmailPolicy(env: Readonly<Record<string,string|undefined>>, recipient: unknown): RuntimeEmailPolicy;

export function permitsOpenStagingCandidateOtpDelivery(env: Readonly<Record<string,string|undefined>>): boolean;
export function evaluateCandidateEmailOtpPolicy(env: Readonly<Record<string,string|undefined>>, recipient: unknown): RuntimeEmailPolicy;

export function evaluateRecruitmentEmailPolicy(env: Readonly<Record<string,string|undefined>>, recipient: unknown): RuntimeEmailPolicy;
export function inspectStagingEmailConfiguration(env: Readonly<Record<string,string|undefined>>): {
 mode: 'console' | 'allowlist' | 'recruitment-and-allowlist' | 'recruitment-only' | null;
 reasonCode: string | null;
};
