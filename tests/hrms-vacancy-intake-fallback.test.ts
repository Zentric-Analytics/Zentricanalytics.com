import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { enableExistingVacancyHrFallback } from "../src/lib/hr/recruitment/vacancy-intake-fallback";
import { lockPublicationEligibility } from "../src/lib/hr/recruitment/publication-lock";
import { lockHrAccountEligibility } from "../src/lib/hr/recruitment/hr-authority-lock";
import { appendHrAudit } from "../src/lib/hr/audit";

vi.mock("../src/lib/hr/recruitment/publication-lock", () => ({ lockPublicationEligibility: vi.fn() }));
vi.mock("../src/lib/hr/recruitment/hr-authority-lock", () => ({ lockHrAccountEligibility: vi.fn() }));
vi.mock("../src/lib/hr/audit", () => ({ appendHrAudit: vi.fn() }));

function fixture() {
  vi.clearAllMocks();
  const vacancy = {
    id: "vacancy", organizationId: "org", status: "APPROVED", version: 3, approvedVersion: 3,
    createdById: "creator", responsibleHrUserId: "hr", intakeHrFallbackEnabled: false,
  };
  const actor = { id: "creator", isPrimaryAdmin: false, roles: [{ role: { organizationId: "org", key: "ADMIN" } }] };
  const db = {
    hrVacancy: { findFirstOrThrow: vi.fn().mockResolvedValue(vacancy), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    hrUser: { findFirst: vi.fn().mockResolvedValueOnce(actor).mockResolvedValue({ id: "hr" }) },
  };
  const tx = db as unknown as Prisma.TransactionClient;
  const run = (overrides: Partial<Parameters<typeof enableExistingVacancyHrFallback>[1]> = {}) =>
    enableExistingVacancyHrFallback(tx, { organizationId: "org", vacancyId: "vacancy",
      actorUserId: "creator", expectedVersion: 3, reason: "Restore eligible named HR routing", ...overrides });
  const noWrites = () => {
    expect(db.hrVacancy.updateMany).not.toHaveBeenCalled();
    expect(appendHrAudit).not.toHaveBeenCalled();
  };
  return { vacancy, actor, db, tx, run, noWrites };
}

describe("existing vacancy Stage 1 fallback recovery", () => {
  it("enables only the fallback, retains approval and publication status, and audits the decision", async () => {
    const f = fixture();
    await f.run();
    expect(lockPublicationEligibility).toHaveBeenCalledWith(f.tx, "org", "vacancy");
    expect(lockHrAccountEligibility).toHaveBeenCalledWith(f.tx, "org", "creator");
    expect(f.db.hrVacancy.findFirstOrThrow).toHaveBeenCalledWith({ where: { id: "vacancy", organizationId: "org" } });
    expect(f.db.hrVacancy.updateMany).toHaveBeenCalledWith({
      where: { id: "vacancy", organizationId: "org", version: 3, intakeHrFallbackEnabled: false },
      data: { intakeHrFallbackEnabled: true, version: { increment: 1 }, updatedById: "creator" },
    });
    expect(appendHrAudit).toHaveBeenCalledWith(f.tx, expect.objectContaining({
      action: "hr.vacancy.intake_hr_fallback.enabled", actorUserId: "creator",
      reason: "Restore eligible named HR routing",
    }));
    expect(f.db.hrUser.findFirst).toHaveBeenNthCalledWith(2, {
      where: { id: "hr", organizationId: "org", status: "ACTIVE", deletedAt: null,
        roles: { some: { revokedAt: null, role: { organizationId: "org", key: { in: ["ADMIN", "HR_ADMIN"] } } } } },
      select: { id: true },
    });
  });
  it("rejects a different creator without primary administrator authority", async () => {
    const f = fixture(); f.vacancy.createdById = "someone-else";
    await expect(f.run()).rejects.toThrow("authorized vacancy creator");
    f.noWrites();
  });
  it("rejects a missing active publication authority", async () => {
    const f = fixture(); f.db.hrUser.findFirst.mockReset().mockResolvedValue(null);
    await expect(f.run()).rejects.toThrow("authorized vacancy creator");
    f.noWrites();
  });
  it("rejects inactive or unauthorized named HR", async () => {
    const f = fixture(); f.db.hrUser.findFirst.mockReset().mockResolvedValueOnce(f.actor).mockResolvedValueOnce(null);
    await expect(f.run()).rejects.toThrow("active responsible HR");
    f.noWrites();
  });
  it.each(["CLOSED", "FILLED", "CANCELLED"])("does not change a %s vacancy", async status => {
    const f = fixture(); f.vacancy.status = status;
    await expect(f.run()).rejects.toThrow("terminal vacancy");
    f.noWrites();
  });
  it("rejects stale version and does not audit an unsuccessful compare-and-set", async () => {
    const f = fixture(); await expect(f.run({ expectedVersion: 2 })).rejects.toThrow("vacancy changed");
    f.noWrites();
    const concurrent = fixture();
    concurrent.db.hrVacancy.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(concurrent.run()).rejects.toThrow("vacancy changed");
    expect(appendHrAudit).not.toHaveBeenCalled();
  });
});
