import { describe, expect, it } from "vitest";
import {
  assertHiringTeamPermission,
  assertOptimisticVersion,
  effectiveHiringTeamPermissions,
} from "../src/lib/hr/recruitment/hiring-teams";

describe("Hiring Team permission boundaries", () => {
  it("requires both organization permission and active team-specific grant", () => {
    expect(effectiveHiringTeamPermissions({
      organizationPermissions: new Set(["application.view", "application.review"]),
      membershipActive: true,
      teamPermissions: ["application.view", "offer.issue"],
    })).toEqual(new Set(["application.view"]));
    expect(() => assertHiringTeamPermission({
      organizationPermissions: new Set(["application.view"]),
      membershipActive: true,
      teamPermissions: ["application.view"],
      required: "application.view",
    })).not.toThrow();
  });

  it("revokes every capability when membership is inactive", () => {
    expect(() => assertHiringTeamPermission({
      organizationPermissions: new Set(["application.view"]),
      membershipActive: false,
      teamPermissions: ["application.view"],
      required: "application.view",
    })).toThrow("Hiring Team permission required");
  });

  it("rejects stale concurrent membership edits", () => {
    expect(() => assertOptimisticVersion(3, 2)).toThrow("updated by another user");
    expect(() => assertOptimisticVersion(3, 3)).not.toThrow();
  });
});
