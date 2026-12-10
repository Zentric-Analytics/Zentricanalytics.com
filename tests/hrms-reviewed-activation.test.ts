import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { activateReadyEmployee } from "../src/lib/hr/recruitment/prehire";
import { enqueueHrEmail } from "../src/lib/hr/notifications/outbox";
import { requireFinalizedRecruitmentConversionAuthority } from "../src/lib/hr/recruitment/final-hiring";
import { verifiedEmployeeMailbox } from "../src/lib/hr/recruitment/mailbox-proof";

vi.mock("../src/lib/hr/notifications/outbox", () => ({ enqueueHrEmail: vi.fn() }));
vi.mock("../src/lib/hr/recruitment/final-hiring", () => ({ requireFinalizedRecruitmentConversionAuthority: vi.fn() }));
vi.mock("../src/lib/hr/recruitment/mailbox-proof", () => ({ verifiedEmployeeMailbox: vi.fn() }));

const now = new Date("2026-09-05");
const startDate = new Date("2026-09-01");
const assignment = { isPrimary: true, positionId: "position", departmentId: "department", legalEntityId: "employer", locationId: "worksite" };

function fixture(overrides: Record<string, unknown> = {}) {
  const employee = { id: "employee", organizationId: "org", companyEmail: "employee@company.test", employmentStatus: "PRE_HIRE",
    recruitmentApplicationId: "application", startDate, legalFirstName: "Test", lastName: "Person",
    employmentAssignments: [assignment], lifecycleInstances: [{ id: "lifecycle", tasks: [{ required: true, status: "COMPLETED" }] }],
    user: { id: "user", organizationId: "org", email: "employee@company.test", passwordHash: "hash", mfaEnabled: true,
      mfaSecretEncrypted: "encrypted-secret", status: "ACTIVE", roles: [{ role: { organizationId: "org", key: "EMPLOYEE" } }] }, ...overrides };
  const conversion = { id: "conversion", organizationId: "org", applicationId: "application", lifecycleInstanceId: "lifecycle",
    companyApprovalId: "company-approval", finalHrApprovalId: "final-hr-approval" };
  const acceptedVersion = { startDate: employee.startDate, startKind: "DATE_ONLY", startLocalDate: "2026-09-01", startTimezone: "UTC",
    startWorksiteId: assignment.locationId, startPolicyId: "start-policy", startLateMode: "RUN_WHEN_READY", startGraceMinutes: 30,
    positionId: assignment.positionId, departmentId: assignment.departmentId, legalEntityId: assignment.legalEntityId };
  const mocks = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "actor" }]),
    hrUserRole: { findFirst: vi.fn().mockResolvedValue({ id: "activation-operator-role" }) },
    hrRecruitmentActivation: { findFirst: vi.fn().mockResolvedValue({ leaseId: "lease", leaseExpiresAt: new Date("2026-09-06") }),
      upsert: vi.fn().mockResolvedValue({ employeeActivatedAt: now }) },
    hrRecruitmentOffer: { findFirstOrThrow: vi.fn().mockResolvedValue({ acceptedVersion }) },
    hrEmployee: { findFirstOrThrow: vi.fn().mockResolvedValue(employee), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    hrPreHireConversion: { findUnique: vi.fn().mockResolvedValue(conversion) },
    hiringStage: { findFirst: vi.fn().mockResolvedValue({ status: "Approved" }) },
    hrEmployeeStatusHistory: { create: vi.fn() },
    hrAuditEvent: { create: vi.fn() },
  };
  return { tx: mocks as unknown as Prisma.TransactionClient, mocks, employee };
}
const input = { organizationId: "org", employeeId: "employee", actorUserId: "hr", source: "USER" as const, now, leaseId: "lease" };
describe("reviewed recruitment activation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifiedEmployeeMailbox).mockResolvedValue(true);
  });
  it.each(["USER", "SCHEDULED_JOB"] as const)("records activation history atomically via %s", async source => {
    const f = fixture();
    await activateReadyEmployee(f.tx, { ...input, source });
    const actor = source === "USER" ? "hr" : null;
    expect(f.mocks.hrEmployeeStatusHistory.create).toHaveBeenCalledExactlyOnceWith({ data: {
      organizationId: "org", employeeId: "employee", previousStatus: "PRE_HIRE", newStatus: "ACTIVE",
      effectiveAt: now, changedById: actor, source, reason: `Activation readiness passed via ${source}`,
    } });
    expect(f.mocks.hrAuditEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ actorUserId: actor ?? undefined }) });
  });
  it("does not repeat an already recorded activation", async () => {
    const f = fixture(); f.mocks.hrRecruitmentActivation.findFirst.mockResolvedValue({ employeeActivatedAt: now } as never);
    await activateReadyEmployee(f.tx, input);
    expect(f.mocks.hrEmployee.updateMany).not.toHaveBeenCalled();
    expect(f.mocks.hrEmployeeStatusHistory.create).not.toHaveBeenCalled();
  });
  it("rejects a concurrent state change without history or audit", async () => {
    const f = fixture(); f.mocks.hrEmployee.updateMany.mockResolvedValue({ count: 0 });
    await expect(activateReadyEmployee(f.tx, input)).rejects.toThrow("EMPLOYMENT_STATE_CHANGED");
    expect(f.mocks.hrEmployeeStatusHistory.create).not.toHaveBeenCalled();
    expect(f.mocks.hrAuditEvent.create).not.toHaveBeenCalled();
  });
  it("propagates history failure so the caller rolls back activation", async () => {
    const f = fixture(); f.mocks.hrEmployeeStatusHistory.create.mockRejectedValue(new Error("history unavailable"));
    await expect(activateReadyEmployee(f.tx, input)).rejects.toThrow("history unavailable");
    expect(f.mocks.hrRecruitmentActivation.upsert).not.toHaveBeenCalled();
    expect(f.mocks.hrAuditEvent.create).not.toHaveBeenCalled();
  });
  it("requires an actor for a manual activation", async () => {
    const f = fixture();
    await expect(activateReadyEmployee(f.tx, { ...input, actorUserId: undefined })).rejects.toThrow("OPERATOR_AUTHORITY_REQUIRED");
    expect(f.mocks.hrEmployee.updateMany).not.toHaveBeenCalled();
  });
  it("requires a current activation claim", async () => {
    const f = fixture();
    await expect(activateReadyEmployee(f.tx, { ...input, leaseId: "stale" })).rejects.toThrow("ACTIVATION_CLAIM_REQUIRED");
    expect(f.mocks.hrEmployee.updateMany).not.toHaveBeenCalled();
  });
  it.each(["ACTIVE", "TERMINATED", "ARCHIVED", "DRAFT"])("does not invent a pre-hire transition from %s", async employmentStatus => {
    const f = fixture({ employmentStatus });
    await expect(activateReadyEmployee(f.tx, input)).rejects.toThrow("EMPLOYMENT_STATE_NOT_ELIGIBLE");
    expect(f.mocks.hrEmployeeStatusHistory.create).not.toHaveBeenCalled();
  });
  it("does not substitute an unrelated completed lifecycle", async () => {
    const f = fixture({ lifecycleInstances: [{ id: "unrelated", tasks: [{ required: true, status: "COMPLETED" }] }] });
    await expect(activateReadyEmployee(f.tx, input)).rejects.toThrow("blocking_requirements_incomplete");
    expect(f.mocks.hrEmployee.updateMany).not.toHaveBeenCalled();
  });
  it("does not provision an account from personal email", async () => {
    const { tx, mocks } = fixture({ user: null, personalEmail: "personal@example.test" });
    await expect(activateReadyEmployee(tx, input)).rejects.toThrow("security_setup_incomplete");
    expect(mocks.hrEmployee.updateMany).not.toHaveBeenCalled();
  });
  it("requires login company identity to match employee record", async () => {
    const { tx } = fixture({ companyEmail: "other@company.test" });
    await expect(activateReadyEmployee(tx, input)).rejects.toThrow("LINKED_COMPANY_ACCOUNT_REQUIRED");
  });
  it("requires an active employee role", async () => {
    const f = fixture();
    f.employee.user.roles = [];
    await expect(activateReadyEmployee(f.tx, input)).rejects.toThrow("EMPLOYEE_ROLE_REQUIRED");
  });
  it("does not reactivate suspended or incomplete-security accounts", async () => {
    for (const patch of [{ status: "SUSPENDED" }, { mfaEnabled: false }, { passwordHash: "" }]) {
      const f = fixture(); Object.assign(f.employee.user, patch);
      await expect(activateReadyEmployee(f.tx, input)).rejects.toThrow("security_setup_incomplete");
    }
  });
  it("retains employment start-date and required-task gates", async () => {
    const future = fixture({ startDate: new Date("2026-10-01") });
    await expect(activateReadyEmployee(future.tx, input)).rejects.toThrow("start_date_not_reached");
    const incomplete = fixture({ lifecycleInstances: [{ id: "lifecycle", tasks: [{ required: true, status: "PENDING" }] }] });
    await expect(activateReadyEmployee(incomplete.tx, input)).rejects.toThrow("blocking_requirements_incomplete");
  });
  it("activates a ready employee without issuing another invitation", async () => {
    const { tx, mocks } = fixture();
    await expect(activateReadyEmployee(tx, input)).resolves.toMatchObject({ employeeActivatedAt: now });
    expect(mocks.hrEmployee.updateMany).toHaveBeenCalledWith({ where: { id: "employee", organizationId: "org", employmentStatus: "PRE_HIRE" }, data: { employmentStatus: "ACTIVE" } });
    expect(enqueueHrEmail).toHaveBeenCalledExactlyOnceWith(tx, expect.objectContaining({ template: "hr-employee-activated" }));
  });
  it("requires stage eight final approval even for an existing linked account", async () => {
    const { tx, mocks } = fixture();
    mocks.hiringStage.findFirst.mockResolvedValueOnce(null);
    await expect(activateReadyEmployee(tx, input)).rejects.toThrow("final_hr_approval_missing");
    expect(requireFinalizedRecruitmentConversionAuthority).toHaveBeenCalledWith(tx, { organizationId: "org", applicationId: "application", employeeId: "employee" });
  });
  it("requires current company mailbox proof", async () => {
    const f = fixture();
    vi.mocked(verifiedEmployeeMailbox).mockResolvedValueOnce(false);
    await expect(activateReadyEmployee(f.tx, input)).rejects.toThrow("CURRENT_MAILBOX_PROOF_REQUIRED");
    expect(f.mocks.hrEmployee.updateMany).not.toHaveBeenCalled();
  });
});
