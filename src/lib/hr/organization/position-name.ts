/**
 * Offer versions require contractual position titles of at least two characters.
 * Keep reusable directory positions within that constraint so they remain usable
 * through vacancy and offer creation.
 */
export function isValidJobPositionName(name: string): boolean {
  return name.trim().length >= 2;
}
