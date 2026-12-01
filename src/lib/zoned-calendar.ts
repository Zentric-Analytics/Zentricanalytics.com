type CivilTime = { year: number; month: number; day: number; hour: number; minute: number; second: number; millisecond: number };
function formatter(timezone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
}
function parts(instant: Date, format: Intl.DateTimeFormat): CivilTime {
  if (!Number.isFinite(instant.getTime())) throw new Error('INVALID_ZONED_DATE');
  const p = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, part.value]));
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour), minute: Number(p.minute), second: Number(p.second), millisecond: instant.getUTCMilliseconds() };
}
function civilMilliseconds(p: CivilTime) {
  const date = new Date(0); date.setUTCFullYear(p.year, p.month - 1, p.day); date.setUTCHours(p.hour, p.minute, p.second, p.millisecond);
  if (!Number.isInteger(p.year) || p.year < 1 || p.year > 9999 || date.getUTCFullYear() !== p.year || date.getUTCMonth() !== p.month - 1 || date.getUTCDate() !== p.day || date.getUTCHours() !== p.hour || date.getUTCMinutes() !== p.minute || date.getUTCSeconds() !== p.second || date.getUTCMilliseconds() !== p.millisecond) throw new Error('INVALID_ZONED_DATE');
  return date.getTime();
}

/** No country/business default. Ambiguous or missing local times require review. */
export function zonedDateTime(p: CivilTime, timezone: string) {
  const target = civilMilliseconds(p), format = formatter(timezone), offsets = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) {
    const sample = new Date(target + hours * 3600000); offsets.add(civilMilliseconds(parts(sample, format)) - sample.getTime());
  }
  const matches = [...offsets].map(offset => new Date(target - offset)).filter(instant => civilMilliseconds(parts(instant, format)) === target);
  if (matches.length !== 1) throw new Error('ZONED_TIME_REVIEW_REQUIRED');
  return matches[0];
}

export function addZonedCalendarMonths(anchor: Date, months: number, timezone: string) {
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new Error('INVALID_ZONED_DATE');
  const original = parts(anchor, formatter(timezone));
  const month = new Date(0); month.setUTCFullYear(original.year, original.month - 1 + months, 1); month.setUTCHours(0,0,0,0);
  const last = new Date(month); last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return zonedDateTime({ ...original, year: month.getUTCFullYear(), month: month.getUTCMonth() + 1, day: Math.min(original.day, last.getUTCDate()) }, timezone);
}
