import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ token: "synthetic-invitation-token", consumed: vi.fn(), createSession: vi.fn(), deleted: false }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: state.token }), delete: () => { state.deleted = true; } }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url, digest: "NEXT_REDIRECT" }); } }));
vi.mock("@/lib/hr/auth/invitations", () => ({ consumeHrInvitation: state.consumed, HrInvitationAcceptanceError: class HrInvitationAcceptanceError extends Error { code: string; constructor(code: string) { super(code); this.code = code; } } }));
vi.mock("@/lib/hr/auth/session", () => ({ createHrSession: state.createSession }));

import { acceptInvitationAction } from "../src/app/hr/invitation/actions";

function form() { const value = new FormData(); value.set("password", "SyntheticStrongPassword123"); value.set("confirmPassword", "SyntheticStrongPassword123"); return value; }

describe("invitation acceptance navigation recovery", () => {
  it("does not report an invalid invitation when password acceptance committed but session creation failed", async () => {
    state.deleted = false;
    state.consumed.mockResolvedValue({ id: "synthetic-user" });
    state.createSession.mockRejectedValue(new Error("synthetic session store outage"));
    await expect(acceptInvitationAction(form())).rejects.toMatchObject({ url: "/hr/invitation?error=setup_accepted" });
    expect(state.consumed).toHaveBeenCalledWith(state.token, "SyntheticStrongPassword123");
    expect(state.deleted).toBe(true);
  });
});
