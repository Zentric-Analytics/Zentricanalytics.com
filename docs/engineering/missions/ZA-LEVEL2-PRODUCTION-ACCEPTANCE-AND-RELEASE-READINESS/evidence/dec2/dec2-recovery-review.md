# Independent December 2 recovery-evidence assessment

Runtime source remains e5b3bb3a573880a33d3a1e962454a84b93fc2b09. This is an evidence-only review of dec2-verify-restored-integrity.cjs, dec2-inspect-restore-difference.cjs and restore-c954b2cc18.json. No database rerun, source edit or live operation was performed.

## Constraint comparison
The two recorded differences are equivalent. ContactRetentionPolicy_policy_check flattens only the first parenthesized AND of months>=1 and months<=120. HrScheduleInterval_bounds_check does the same for weekday>=0 and weekday<=6. The remaining comparison, regex, OR, ANY, IS NOT NULL, column, cast and literal tokens remain byte-for-byte identical. Both expressions are pure comparisons; the grouping change adds/removes no operand and changes no operator or evaluation obligation.

SQL AND is associative under its three-valued TRUE/FALSE/UNKNOWN semantics: FALSE dominates; otherwise UNKNOWN propagates; otherwise TRUE. Consequently (A AND B) AND C and A AND B AND C have identical results, including NULL inputs. CHECK accepts TRUE or UNKNOWN and rejects FALSE, so acceptance behavior is unchanged. This is not a general permission to remove parentheses around OR or change null-handling predicates.

The helper permits replacement only for these two named constraints and these exact initial CHECK fragments, then requires equality to the restored definition and finally compares the complete remaining inventory. I independently checked that both recorded source definitions actually start with the precise allowed fragment and that the exact replacement alone yields each complete restored string. No other differing token is ignored in this receipt. Missing constraints fail the lookup; extra definitions or other differences fail final complete inventory comparison. Raw source/restored strings and explicit reasons remain recorded even though normalized inventory definitions are compared using the source text.

## Receipt consistency and fingerprint
Independently recomputed dump SHA256 equals24a5f7af0f0e7039e91c3227f08a214368a261dcb177df4704a36d6580f3801e. Receipt has287 table-count entries and287 content-hash entries,829 constraint definitions matching its829 constraint count,65 noninternal trigger definitions,77 migration-ledger rows and exactly2 semantic exceptions. The newly added employee storage custody trigger is included. The receipt reports matching counts, sorted row-content hashes and trigger definitions after local dump/restore.

## Scope of conclusion
The two permitted normalizations preserve constraint semantics and do not conceal a genuine constraint change in the inspected evidence. This supports the bounded local synthetic recovery result. Row-content checks use MD5 fingerprints, suitable here for accidental-difference comparison but not an adversarial collision-proof content signature. pg_get_triggerdef compares trigger bindings, not separately the bodies of referenced functions. This inventory is not complete proof of every database object, grants, owners, external private objects, PITR, live recovery objectives or live restore authorization. The existing explicit --no-owner/--no-privileges limitations remain applicable. The recorded milliseconds measure this verification helper, not a standalone live RTO.

Reviewed2026-12-02UTC; no new defect found in the limited constraint-normalization logic for this receipt.
