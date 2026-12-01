import { prisma } from '@/lib/prisma';
import { requirePermission } from '@/lib/hr/permissions/authorize';
import { preparePayrollCalendarPolicyFormAction, approvePayrollCalendarPolicyFormAction, createGovernedPayrollCalendarPeriodFormAction } from '../calendar-actions';

export const dynamic = 'force-dynamic';
export default async function PayrollCalendarPage() {
  const auth = await requirePermission('payroll.rules.manage'), organizationId = auth.user.organizationId;
  const [entities, groups, holidays, settings, periods] = await Promise.all([
    prisma.hrLegalEntity.findMany({ where: { organizationId, status: 'ACTIVE' }, take: 100, orderBy: { name: 'asc' } }),
    prisma.hrPayrollPayGroup.findMany({ where: { organizationId, status: 'ACTIVE', frequency: 'MONTHLY' }, take: 100, orderBy: { name: 'asc' } }),
    prisma.hrHolidayCalendarVersion.findMany({ where: { publishedAt: { lte: new Date() }, holidayCalendar: { organizationId, status: 'ACTIVE' } }, include: { holidayCalendar: { select: { name: true } } }, take: 100, orderBy: { createdAt: 'desc' } }),
    prisma.hrOrganizationSetting.findMany({ where: { organizationId, OR: [{ key: { startsWith: 'payroll-calendar-review:' } }, { key: { startsWith: 'payroll-calendar:' } }] }, take: 200, orderBy: { createdAt: 'desc' } }),
    prisma.hrPayrollCalendarPeriod.findMany({ where: { organizationId }, take: 50, orderBy: { createdAt: 'desc' } }),
  ]);
  const values = settings.map(row => ({ ...row, data: row.value && typeof row.value === 'object' && !Array.isArray(row.value) ? row.value as Record<string, unknown> : {} }));
  const approved = values.filter(row => row.key.startsWith('payroll-calendar:'));
  const pending = values.filter(row => row.key.startsWith('payroll-calendar-review:') && !approved.some(item => item.data.legalEntityId === row.data.legalEntityId && item.data.payGroupId === row.data.payGroupId && item.data.version === row.data.version));
  const field = (name: string, label: string, type = 'text') => <label className="text-sm" key={name}>{label}<input className="input mt-1" name={name} type={type} required /></label>;
  const paymentDate = (instant: Date, timezone: string) => {
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant); }
    catch { return 'Calendar review required'; }
  };
  return <><h1 className="text-3xl font-bold">Payroll calendars</h1><p className="mt-2 text-slate-600">Prepare jurisdiction-specific schedules, obtain independent approval, then create governed periods. Payroll certification and financial approvals remain separate.</p>
    <section className="mt-6 rounded-xl border bg-white p-5"><h2 className="text-xl font-semibold">Prepare a calendar policy</h2><p className="mt-2 text-sm">For Nigeria, use Africa/Lagos and the approved Nigerian holiday version. The nominal day is 29; February is fixed to 28 and never moves for weekends or holidays. Other jurisdictions use their own approved settings.</p>
      <form action={preparePayrollCalendarPolicyFormAction} className="mt-4 grid gap-4 md:grid-cols-2">
        <input type="hidden" name="organizationId" value={organizationId}/>
        <label className="text-sm">Legal entity<select className="input mt-1" name="legalEntityId" required defaultValue=""><option value="" disabled>Select legal entity</option>{entities.map(row => <option key={row.id} value={row.id}>{row.name} · {row.countryCode} · {row.timezone}</option>)}</select></label>
        <label className="text-sm">Pay group<select className="input mt-1" name="payGroupId" required defaultValue=""><option value="" disabled>Select pay group</option>{groups.map(row => <option key={row.id} value={row.id}>{row.name} · {row.timezone}</option>)}</select></label>
        <label className="text-sm">Published holiday version<select className="input mt-1" name="holidayCalendarVersionId" required defaultValue=""><option value="" disabled>Select holiday calendar</option>{holidays.map(row => <option key={row.id} value={row.id}>{row.holidayCalendar.name} · v{row.version} · {row.timezone}</option>)}</select></label>
        {field('countryCode', 'Country code')}{field('jurisdictionCode', 'Jurisdiction code')}{field('timezone', 'Approved timezone')}{field('version', 'New policy version', 'number')}{field('minYear', 'First approved year', 'number')}{field('maxYear', 'Last approved year', 'number')}{field('nominalDay', 'Approved nominal payment day', 'number')}{field('ownerApprovalRef', 'Approval reference')}
        <label className="text-sm">Business-day adjustment<select className="input mt-1" name="adjustment" required defaultValue=""><option value="" disabled>Select approved adjustment</option><option value="NONE">No adjustment</option><option value="PRECEDING_BUSINESS_DAY">Preceding business day</option></select></label>
        <fieldset className="md:col-span-2"><legend className="text-sm">Approved weekend days</legend><div className="mt-2 flex flex-wrap gap-3">{['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map((day,index) => <label key={day} className="text-sm"><input type="checkbox" name="weekendDays" value={index}/> {day}</label>)}</div></fieldset>
        <button className="btn btn-primary md:col-span-2">Submit for independent approval</button>
      </form>
    </section>
    <section className="mt-6"><h2 className="text-xl font-semibold">Awaiting approval</h2>{pending.map(row => <article key={row.id} className="mt-3 rounded-xl border bg-white p-4"><p>{String(row.data.countryCode)} · {String(row.data.timezone)} · v{String(row.data.version)} · {String(row.data.minYear)}–{String(row.data.maxYear)}</p><p className="mt-2 text-sm">Legal entity: {entities.find(entity => entity.id === row.data.legalEntityId)?.name ?? String(row.data.legalEntityId)} · Pay group: {groups.find(group => group.id === row.data.payGroupId)?.name ?? String(row.data.payGroupId)}</p><p className="mt-2 text-sm">Jurisdiction: {String(row.data.jurisdictionCode)} · Holiday version: {holidays.find(holiday => holiday.id === row.data.holidayCalendarVersionId)?.holidayCalendar.name ?? String(row.data.holidayCalendarVersionId)} · {String(row.data.holidayCalendarVersionId)}</p><p className="mt-2 text-sm">Nominal day: {String(row.data.nominalDay)} · Adjustment: {String(row.data.adjustment)} · Weekend days: {Array.isArray(row.data.weekendDays) ? row.data.weekendDays.join(", ") : "Review required"}</p><p className="mt-2 text-sm">Approval reference: {String(row.data.ownerApprovalRef)} · Prepared by: {String(row.data.preparedById)}</p>{row.data.preparedById !== auth.user.id && (row.data.countryCode !== 'NG' || auth.roles.includes('PAYROLL_ADMIN')) ? <form action={approvePayrollCalendarPolicyFormAction} className="mt-3"><input type="hidden" name="reviewId" value={row.key.slice('payroll-calendar-review:'.length)}/><button className="btn btn-primary">Approve calendar policy</button></form> : <p className="mt-2 text-sm">An independent authorized reviewer must approve this policy.</p>}</article>)}{!pending.length ? <p className="mt-2 text-sm">No calendar policies await approval.</p> : null}</section>
    <section className="mt-6 rounded-xl border bg-white p-5"><h2 className="text-xl font-semibold">Create a calendar period</h2><p className="mt-2 text-sm">Enter approved timing as ISO 8601 timestamps with an explicit offset, for example 2027-02-01T00:00:00+01:00. The payment date comes from the selected approved policy.</p>
      <form action={createGovernedPayrollCalendarPeriodFormAction} className="mt-4 grid gap-4 md:grid-cols-2"><label className="text-sm">Approved configuration<select className="input mt-1" name="configuration" required defaultValue=""><option value="" disabled>Select configuration</option>{approved.map(row => <option key={row.id} value={`${row.data.legalEntityId}:${row.data.payGroupId}:${row.data.version}`}>{String(row.data.countryCode)} · {String(row.data.timezone)} · v{String(row.data.version)}</option>)}</select></label>
        {field('periodKey','Period reference')}{field('year','Year','number')}{field('month','Month','number')}{field('startsAt','Period starts')}{field('endsAt','Period ends')}{field('cutoffAt','Input cutoff')}{field('freezeAt','Input freeze')}{field('calculationOpensAt','Calculation opens')}{field('approvalDueAt','Approval due')}{field('accountingDate','Approved accounting date')}
        <button className="btn btn-primary md:col-span-2">Create governed period</button></form>
    </section>
    <section className="mt-6"><h2 className="text-xl font-semibold">Recent calendar periods</h2>{periods.map(period => <p key={period.id} className="mt-3 rounded-xl border bg-white p-4">{period.periodKey} · {paymentDate(period.intendedPaymentAt, period.timezone)} · {period.timezone} · {period.paymentDateRule ?? 'Review required'}</p>)}</section>
  </>;
}


