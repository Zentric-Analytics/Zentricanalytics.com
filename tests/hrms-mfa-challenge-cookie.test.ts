import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(), set: vi.fn(), organization: vi.fn(), begin: vi.fn(), complete: vi.fn(), session: vi.fn(), unseal: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.get, set: mocks.set }),
  headers: async () => new Headers({ "x-forwarded-for": "127.0.0.1", "user-agent": "Synthetic browser" }),
}));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock("@/lib/prisma", () => ({ isDatabaseConfigured: () => true, prisma: { hrOrganization: { findUnique: mocks.organization } } }));
vi.mock("@/lib/hr/auth/login", () => ({ beginHrLogin: mocks.begin, completeHrMfaLogin: mocks.complete, GENERIC_LOGIN_ERROR: "Invalid sign-in" }));
vi.mock("@/lib/hr/auth/crypto", () => ({ sealHrCredential: () => "test-sealed-challenge", unsealHrCredential: mocks.unseal }));
vi.mock("@/lib/hr/auth/session", () => ({ createHrSession: mocks.session }));
import { cancelHrMfaAction, hrLoginAction, hrMfaAction } from "../src/app/hr/login/actions";
import { sha256 } from "../src/lib/security";

const name = "za_hr_mfa_challenge";
const options = { path: "/hr/login", httpOnly: true, secure: false, sameSite: "lax" };
const expiry = { ...options, expires: new Date(0), maxAge: 0 };
const challenge = () => ({ organizationId: "org", userId: "subject", emailHash: "email-hash", ipHash: sha256("127.0.0.1"), expiresAt: Date.now() + 30_000 });
function form(fields: Record<string, string>) {
  const value = new FormData();
  for (const [key, item] of Object.entries(fields)) value.set(key, item);
  return value;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.get.mockReturnValue({ value: "test-sealed-challenge" });
  mocks.unseal.mockImplementation(() => JSON.stringify(challenge()));
  mocks.organization.mockResolvedValue({ id: "org" });
  mocks.begin.mockResolvedValue({ status: "MFA_REQUIRED", userId: "subject", emailHash: "email-hash" });
  mocks.complete.mockResolvedValue({ id: "subject" });
});

it("issues and expires the challenge using identical cookie scope and attributes", async () => {
  await expect(hrLoginAction(form({ email: "synthetic@example.invalid", password: "fixture-password" }))).rejects.toThrow("/hr/login/authenticator");
  expect(mocks.set).toHaveBeenCalledWith(name, "test-sealed-challenge", { ...options, maxAge: 300 });
  await expect(hrMfaAction(form({ code: "123456" }))).rejects.toThrow(/^\/hr$/);
  expect(mocks.set).toHaveBeenLastCalledWith(name, "", expiry);
  expect(mocks.session).toHaveBeenCalledWith("subject", expect.objectContaining({ ipHash: sha256("127.0.0.1") }));
});

it.each([
  ["expired", () => JSON.stringify({ ...challenge(), expiresAt: 0 })],
  ["malformed", () => "invalid-json"],
  ["changed IP", () => JSON.stringify({ ...challenge(), ipHash: "changed" })],
])("expires a %s challenge on the login path before authentication", async (_label, unseal) => {
  mocks.unseal.mockImplementation(unseal);
  await expect(hrMfaAction(form({ code: "123456" }))).rejects.toThrow("sign-in+attempt+expired");
  expect(mocks.set).toHaveBeenCalledWith(name, "", expiry);
  expect(mocks.complete).not.toHaveBeenCalled();
  expect(mocks.session).not.toHaveBeenCalled();
});

it("cancels the exact scoped challenge without creating a session", async () => {
  await expect(cancelHrMfaAction()).rejects.toThrow(/^\/hr\/login$/);
  expect(mocks.set).toHaveBeenCalledWith(name, "", expiry);
  expect(mocks.session).not.toHaveBeenCalled();
});

it("keeps a current challenge retryable after an incorrect code", async () => {
  mocks.complete.mockResolvedValue(null);
  await expect(hrMfaAction(form({ code: "123456" }))).rejects.toThrow("Invalid+authenticator+code");
  expect(mocks.set).not.toHaveBeenCalled();
  expect(mocks.session).not.toHaveBeenCalled();
});
