import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ prisma: { $transaction: vi.fn() }, activate: vi.fn(), requireOperator: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/hr/recruitment/prehire", () => ({ activateReadyEmployee: mocks.activate, requireEmployeeActivationOperator: mocks.requireOperator, EmployeeActivationBlock: class EmployeeActivationBlock extends Error { reasonCode: string; reviewRequired = false; constructor(reasonCode: string) { super(reasonCode); this.reasonCode = reasonCode; } } }));

import { runEmployeeActivation } from "../src/lib/hr/recruitment/activation-runner";

describe("activation runner future-start result", () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it("returns blocked until start when the transactional readiness update commits", async () => {
    const attemptUpdate = vi.fn();
    const tx = {
      hrEmployee: { findFirstOrThrow: vi.fn().mockResolvedValue({ id: "synthetic-employee" }) },
      hrRecruitmentActivation: { upsert: vi.fn().mockResolvedValue({ id: "activation", organizationId: "org", employeeActivatedAt: null, attemptCount: 0, automaticRetries: 0, leaseId: null }), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      hrRecruitmentActivationAttempt: { create: vi.fn().mockResolvedValue({ id: "attempt", retries: 0 }), update: attemptUpdate, updateMany: vi.fn() },
      $queryRaw: vi.fn().mockResolvedValue([]),
    };
    mocks.prisma.$transaction.mockImplementation(async (work: (value: typeof tx) => Promise<unknown>) => work(tx));
    mocks.activate.mockResolvedValue({ disposition: "BLOCKED", employeeActivatedAt: null });
    await expect(runEmployeeActivation({ organizationId: "org", employeeId: "synthetic-employee", source: "AUTHENTICATION", actorUserId: "synthetic-user" }))
      .resolves.toEqual({ status: "BLOCKED", reasonCode: "START_DATE_NOT_REACHED" });
    expect(mocks.activate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ source: "AUTHENTICATION", actorUserId: "synthetic-user" }));
    expect(attemptUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "BLOCKED", reasonCode: "START_DATE_NOT_REACHED" }) }));
  });
});
