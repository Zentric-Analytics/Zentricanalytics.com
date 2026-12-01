# Owner approvals received during this mission

Source: owner reply to ODR-001/002/003 in this Codex chat on2026-12-01. The text below preserves the supplied decision wording. The machine-readable register distinguishes business approval from operational activation and records remaining questions. No silence is approval.

## ODR-001 — Owner-Approved Contact Email Routing

I approve the following configuration for the Zentric Analytics website's Contact Us form:
- Destination (To): support@zentricanalytics.com
- Sender (From): noreply@zentricanalytics.com
- Reply-To: The email address submitted by the website visitor.
Codex should validate the visitor's Reply-To address, securely implement this configuration, and preserve all email security, privacy, and delivery safeguards.
Document the implementation, expected behavior, tests, and GitHub changes.
This approval covers email routing configuration only. It does not authorize sending real emails or activating live delivery without separate approval.
Continue the engineering mission.

## ODR-002 — Approved Contact Retention Policy

1. Keep contact enquiries for12 months after they are closed or last handled.
2. Keep active enquiries until resolved, with periodic reviews.
3. If an enquiry is subject to a legal hold or investigation, do not delete it until the hold is officially lifted.
4. Routine deletion can be automated after12 months, but exceptional manual deletion requires authorized approval.
5. Securely delete expired personal information while keeping only necessary, non-personal audit records.
6. Protect all enquiries with encryption, secure access and proper key management.
7. Codex may implement and test this policy, but must not activate deletion of existing live records without my approval.
8. Check applicable privacy requirements and flag any conflicts before activation.
Document all changes and continue the engineering mission.

## ODR-003 — Owner-Approved February Payroll Policy

As the owner of Zentric Analytics, I confirm the following business rule:
1. February salaries must be scheduled for February 28 every year.
2. This applies to regular years and leap years.
3. The date remains February 28 even if it falls on a weekend or public holiday.
4. Do not automatically move the payment date forward or backward.
5. Bank processing and settlement procedures are separate from Zentric Analytics' official payroll date policy and must not change this rule.
6. Implement and thoroughly test this business rule within the payroll calendar system.
7. Preserve all payroll authorization, certification and financial security controls.
8. Do not execute real payroll or initiate bank transactions.
Document this decision, the implementation and expected behavior in the mission's engineering records.
The supported year range, timezone and holiday-calendar approval authority remain separate questions.
Continue the engineering mission.

## Outstanding follow-ups

ODR-003: supported year range, timezone and holiday-calendar approval authority.
ODR-004: active enquiry review cadence, lifecycle authority, hold/lift authority and exceptional deletion approver.
ODR-005: qualified privacy reviewer and legal basis or revised retention period, given the flagged GAID2025Article49conflict. No live deletion activation is requested or inferred.

