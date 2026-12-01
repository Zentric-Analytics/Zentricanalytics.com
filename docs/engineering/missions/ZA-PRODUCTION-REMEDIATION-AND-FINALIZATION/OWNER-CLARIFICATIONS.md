# Owner clarifications

## ODR-003 — Final Clarification: Nigeria-Only Payroll Policy

I confirm that all previously approved Nigerian payroll-calendar rules are strictly jurisdiction-specific.
1. Nigeria only: Use Africa/Lagos, Nigerian public holidays, and the February 28 payment rule exclusively for Nigerian payroll.
2. Other countries: Each country must use its own approved timezone, holiday calendar, payment schedule, and applicable payroll policies.
3. Global HRMS architecture: Do not hardcode Nigerian rules into shared global payroll logic.
4. Jurisdiction isolation: Resolve payroll calendars and policies using the appropriate legal entity, country/jurisdiction, and approved payroll configuration.
5. Exception approvals: For Nigerian payroll, the existing PAYROLL_ADMIN role approves holiday-calendar exceptions, with separation of duties, appropriate permissions, and audit logging.
6. Future expansion: The architecture must support additional countries without changing or disrupting Nigerian payroll behavior.
7. Testing: Include cross-jurisdiction tests proving that Nigerian holidays, timezone and February payment rules do not affect other countries.
Implement and document these requirements within the ongoing engineering mission. Preserve payroll certification safeguards and do not execute real payroll or financial transactions.
Continue the mission.

## ODR-004 — Proposed Contact Retention Operations Policy

I approve the following policy direction for Zentric Analytics, subject to confirming the appropriate existing roles and applicable privacy requirements:
1. Active contact enquiries must be reviewed at least every 30 days.
2. Authorized support personnel may close and reopen enquiries, with an audit record.
3. Legal holds may only be placed or lifted by authorized Legal/Privacy personnel, with appropriate independent approval for releasing holds.
4. Exceptional manual deletion requires documented approval from an authorized Legal/Privacy decision-maker and a separate authorized approver.
5. The person requesting an exceptional deletion cannot approve their own request.
6. Routine retention expiry should follow the previously approved 12-month policy.
7. Every closure, reopening, legal hold, hold release and deletion decision must be recorded in an audit trail.
8. Investigate existing Zentric Analytics roles and permissions before creating additional ones. Preserve organization isolation and least-privilege access.
9. Implement and test the required engineering controls, but do not activate deletion of existing live records without my separate authorization.
Document everything and continue the engineering mission.

## ODR-005 — Owner-Approved Legal Compliance Decision

As the owner of Zentric Analytics, I approve compliance with the applicable data-protection laws.
1. Use the legally permitted retention period for contact enquiries in each applicable jurisdiction.
2. For Nigeria, apply the six-month rule identified under NDPC GAID 2025 Article 49(3) where applicable, subject to verification by a qualified data-protection professional.
3. Retain information longer only where a valid legal basis or permitted exception exists.
4. The previously proposed 12-month retention period is superseded wherever it conflicts with applicable law.
5. Use a qualified data-protection lawyer or Data Protection Officer to resolve unclear legal requirements.
6. Document the applicable legal basis, retention period, exceptions and implementation.
7. Implement and test the retention controls, but do not activate deletion of existing live records without my separate approval.
Continue the engineering mission while preserving all privacy and security safeguards.
