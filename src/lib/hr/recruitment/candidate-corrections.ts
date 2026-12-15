import { z } from 'zod';

export const stageOneCorrectionFields = ['message', 'skills', 'portfolioUrl', 'cv'] as const;
export const stageOneCorrectionLabels = {
  message: 'Application statement',
  skills: 'Skills',
  portfolioUrl: 'Portfolio URL',
  cv: 'Résumé',
};
export const stageOneCorrectionSchema = z.object({
  submissionId: z.string().min(1),
  instructions: z.string().trim().min(3).max(500),
  fields: z.array(z.enum(stageOneCorrectionFields)).min(1).max(stageOneCorrectionFields.length)
    .transform(fields => [...new Set(fields)]),
});
export type StageOneCorrection = z.infer<typeof stageOneCorrectionSchema>;

export function readStageOneCorrection(metadata: unknown) {
  const value = z.object({ stageOneCorrection: stageOneCorrectionSchema }).safeParse(metadata);
  return value.success ? value.data.stageOneCorrection : null;
}

export const stageTwoCorrectionSchema = z.object({
  submissionId: z.string().min(1),
  instructions: z.string().trim().min(10).max(1000),
});

export function readAgreementCorrection(metadata: unknown) {
  const value = z.object({ agreementCorrection: z.object({
    agreementRevisionId: z.string().min(1), submissionId: z.string().min(1), instructions: z.string(),
  }) }).safeParse(metadata);
  return value.success ? value.data.agreementCorrection : null;
}
