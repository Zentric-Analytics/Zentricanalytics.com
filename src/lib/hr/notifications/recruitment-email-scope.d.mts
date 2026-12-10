export const directRecruitmentTemplates: ReadonlySet<string>;
export const queuedRecruitmentTemplates: readonly string[];
export const contextualRecruitmentTemplates: readonly string[];
export const recruitmentScopeField: string;
export const recruitmentScopeVersion: number;
export function isScopedRecruitmentEmail(row: { template: string; payload: unknown }): boolean;
