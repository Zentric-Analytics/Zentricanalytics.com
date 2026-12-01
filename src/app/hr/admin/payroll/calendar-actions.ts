'use server';
import { preparePayrollCalendarPolicy, approvePayrollCalendarPolicy, createGovernedPayrollCalendarPeriod } from '@/lib/hr/payroll/calendar-governance';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
export async function preparePayrollCalendarPolicyAction(input: Parameters<typeof preparePayrollCalendarPolicy>[0]) { return preparePayrollCalendarPolicy(input); }
export async function approvePayrollCalendarPolicyAction(reviewId: string) { return approvePayrollCalendarPolicy(reviewId); }
export async function createGovernedPayrollCalendarPeriodAction(input: Parameters<typeof createGovernedPayrollCalendarPeriod>[0]) { return createGovernedPayrollCalendarPeriod(input); }
export async function preparePayrollCalendarPolicyFormAction(form: FormData) {
  await preparePayrollCalendarPolicy({ organizationId: z.string().cuid().parse(form.get('organizationId')), legalEntityId: z.string().cuid().parse(form.get('legalEntityId')), payGroupId: z.string().cuid().parse(form.get('payGroupId')), countryCode: z.string().parse(form.get('countryCode')), jurisdictionCode: z.string().parse(form.get('jurisdictionCode')), timezone: z.string().parse(form.get('timezone')), holidayCalendarVersionId: z.string().cuid().parse(form.get('holidayCalendarVersionId')), version: z.coerce.number().int().positive().parse(form.get('version')), minYear: z.coerce.number().int().parse(form.get('minYear')), maxYear: z.coerce.number().int().parse(form.get('maxYear')), nominalDay: z.coerce.number().int().parse(form.get('nominalDay')), adjustment: z.enum(['NONE', 'PRECEDING_BUSINESS_DAY']).parse(form.get('adjustment')), weekendDays: form.getAll('weekendDays').map(day => z.coerce.number().int().min(0).max(6).parse(day)), ownerApprovalRef: z.string().parse(form.get('ownerApprovalRef')), holidayJurisdictionCode: z.string().parse(form.get('jurisdictionCode')) });
  revalidatePath('/hr/admin/payroll/calendar');
}
export async function approvePayrollCalendarPolicyFormAction(form: FormData) {
  await approvePayrollCalendarPolicy(z.string().uuid().parse(form.get('reviewId')));
  revalidatePath('/hr/admin/payroll/calendar');
}
export async function createGovernedPayrollCalendarPeriodFormAction(form: FormData) {
  const [legalEntityId, payGroupId, rawVersion] = z.string().parse(form.get('configuration')).split(':');
  const instant = (name: string) => new Date(z.string().datetime({ offset: true }).parse(form.get(name)));
  await createGovernedPayrollCalendarPeriod({ legalEntityId: z.string().cuid().parse(legalEntityId), payGroupId: z.string().cuid().parse(payGroupId), policyVersion: z.coerce.number().int().positive().parse(rawVersion), year: z.coerce.number().int().parse(form.get('year')), month: z.coerce.number().int().parse(form.get('month')), periodKey: z.string().parse(form.get('periodKey')), startsAt: instant('startsAt'), endsAt: instant('endsAt'), cutoffAt: instant('cutoffAt'), freezeAt: instant('freezeAt'), calculationOpensAt: instant('calculationOpensAt'), approvalDueAt: instant('approvalDueAt'), accountingDate: instant('accountingDate') });
  revalidatePath('/hr/admin/payroll/calendar');
}
