'use client';

import { useActionState, type ComponentPropsWithoutRef } from 'react';
import { RecruitmentForm, type RecruitmentErrors } from '@/components/RecruitmentForm';
import { candidateFormErrors, type CandidateStep } from '@/lib/candidate-validation';

type PortalFormProps = Omit<ComponentPropsWithoutRef<'form'>, 'action'> & {
  stage?: CandidateStep;
  action: (data: FormData) => Promise<void | { fieldErrors: RecruitmentErrors }>;
};

export function PortalForm({ stage, action, ...props }: PortalFormProps) {
  const [errors, submit] = useActionState(async (_previous: RecruitmentErrors, data: FormData) => {
    const result = await action(data);
    return result?.fieldErrors ?? {};
  }, {});

  // React resets uncontrolled inputs after a returning action. Keep the live form
  // (including its FileList) on validation failure. Successful actions redirect.
  return <RecruitmentForm {...props} action={submit} preserveOnReset
    serverErrors={errors} validate={form => candidateFormErrors(stage, form)} />;
}
