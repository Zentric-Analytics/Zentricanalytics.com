import { z } from 'zod';
import {
  initialApplicationSchema, offerDecisionSchema, stage2SubmissionSchema, stage3SubmissionSchema,
  stage5CandidateSubmissionSchema, stage6CandidateSchema, stage7CandidateSchema,
} from './hiring';
import { candidateFileError, candidateUploadsTooLarge, CANDIDATE_UPLOAD_MESSAGE } from './candidate-upload-limits';
import { normalizePhoneForCountry } from './phone';

export const correctionValuesSchema = z.object({
  message: z.string().trim().min(1).max(10000).optional(),
  skills: z.string().trim().min(1).max(4000).optional(),
  portfolioUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).optional(),
});
export const correctionSignature = z.string().trim().min(2).max(160);

const schemas = {
  stage1: initialApplicationSchema,
  stage1Correction: correctionValuesSchema.extend({
    signatureName: correctionSignature,
    signatureConsent: z.literal('on'),
  }),
  stage2: stage2SubmissionSchema,
  stage3: stage3SubmissionSchema,
  stage4: offerDecisionSchema.omit({ decision: true }),
  stage5: stage5CandidateSubmissionSchema,
  stage6: stage6CandidateSchema,
  stage7: stage7CandidateSchema,
};
export type CandidateStep = keyof typeof schemas;

// Keep response values out of errors, including Zod's generated invalid-input details.
export function candidateValidationErrors(stage: CandidateStep | undefined, data: FormData) {
  const errors: Record<string, string> = {};
  const result = stage && schemas[stage].safeParse(Object.fromEntries(data));
  if (result && !result.success) {
    for (const issue of result.error.issues) {
      const name = String(issue.path[0]);
      if (errors[name]) continue;
      if (issue.code === 'too_big') errors[name] = `Use at most ${issue.maximum} characters.`;
      else if (issue.code === 'too_small' && issue.message.startsWith('Too small')) errors[name] = `Enter at least ${issue.minimum} characters.`;
      else if (name === 'portfolioUrl') errors[name] = 'Enter a valid website link, or leave this blank.';
      else if (issue.message.startsWith('Invalid input')) errors[name] = 'Complete this field.';
      else errors[name] = issue.message;
    }
  }
  // Zod object refinements may not run when another field fails its type check.
  const phones = stage === 'stage1' ? ['phone'] : stage === 'stage2' ? ['applicantPhone', 'emergencyContactPhone'] : [];
  for (const prefix of phones) {
    const name = prefix + 'National';
    const phone = normalizePhoneForCountry(String(data.get(prefix + 'CountryIso') ?? ''), String(data.get(name) ?? ''));
    if (!phone.valid) errors[name] = phone.error;
  }
  const tooLarge = candidateUploadsTooLarge(data);
  for (const [name, file] of data) {
    // Empty file controls may arrive as zero-byte blobs through server actions.
    if (typeof file === 'string' || !file.size) continue;
    const error = candidateFileError(file, stage === 'stage2');
    if (error || tooLarge) errors[name] = error ?? CANDIDATE_UPLOAD_MESSAGE;
  }
  const primary = data.get('primaryIdDocument');
  if (stage === 'stage2' && data.get('reusePrimaryIdDocument') !== 'on' && !(primary instanceof File && primary.size)) {
    errors.primaryIdDocument = 'Upload your primary ID document.';
  }
  const secondary = data.get('secondaryIdDocument');
  if (stage === 'stage2' && ((secondary instanceof File && secondary.size) || data.get('reuseSecondaryIdDocument') === 'on')) {
    if (!String(data.get('secondaryIdType') ?? '').trim()) errors.secondaryIdType = 'Select the type of the secondary ID document.';
    if (!String(data.get('secondaryIdNumber') ?? '').trim()) errors.secondaryIdNumber = 'Enter the number on the secondary ID document.';
  }
  return errors;
}

export function candidateFormErrors(stage: CandidateStep | undefined, form: HTMLFormElement) {
  const data = new FormData(form);
  for (const input of form.querySelectorAll<HTMLInputElement>('input[type="file"][name]:enabled')) {
    if (input.files?.length) data.set(input.name, input.files[0]);
  }
  return candidateValidationErrors(stage, data);
}
