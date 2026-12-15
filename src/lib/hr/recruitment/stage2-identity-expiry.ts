import { StageAuthorityError } from "./stage-authority-error";

export function resolveStage2IdentityExpiry(decision: "VERIFIED" | "NOT_VERIFIED", expiryDate?: string,
  noExpiry = false, now = new Date()): Date | null {
  if (decision !== "VERIFIED") return null;
  if (Boolean(expiryDate) === noExpiry) {
    throw new StageAuthorityError("Record the document expiry date or confirm that no expiry is shown.");
  }
  if (!expiryDate) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) throw new StageAuthorityError("Enter a valid document expiry date.");
  const expiresAt = new Date(`${expiryDate}T23:59:59.999Z`);
  if (!Number.isFinite(expiresAt.getTime()) || expiresAt.toISOString().slice(0, 10) !== expiryDate || expiresAt <= now) {
    throw new StageAuthorityError("The identity document is expired or its expiry date is invalid.");
  }
  return expiresAt;
}
