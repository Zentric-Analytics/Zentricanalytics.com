/** Read-only display selection. ENDED can be preclosed for a future transfer. */
export function isAssignmentEffectiveAt(row: { status: string; effectiveFrom: Date; effectiveTo: Date | null }, now: Date) {
  return row.effectiveFrom <= now && ((row.status === 'ACTIVE' && !row.effectiveTo) || (['ACTIVE', 'ENDED'].includes(row.status) && !!row.effectiveTo && row.effectiveTo > now));
}

/** Existing date-only form values are parsed as UTC dates. Show the stored UTC
 * date explicitly instead of allowing the server's host timezone to move it. */
export function storedUtcDate(value: Date | null | undefined) {
  return value ? value.toISOString().slice(0, 10) : '—';
}
