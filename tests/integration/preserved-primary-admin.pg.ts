import { afterAll, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (key: string) => state.cookies.has(key) ? { value: state.cookies.get(key)! } : undefined,
    set: (key: string, value: string) => state.cookies.set(key, value),
  }),
}));

import { prisma } from "@/lib/prisma";
import { beginHrLogin, completeHrMfaLogin } from "@/lib/hr/auth/login";
import { createHrSession, getAuthenticatedHrUser, revokeCurrentHrSession } from "@/lib/hr/auth/session";
import { totpCode } from "@/lib/hr/auth/totp";

afterAll(() => prisma.$disconnect());

it("authenticates the unchanged primary identity through password, MFA and session after the physical reset", async () => {
  const target = new URL(process.env.DATABASE_URL ?? "postgresql://invalid/invalid");
  expect([process.env.APP_ENV, target.hostname, target.port, target.pathname]).toEqual([
    "test", "127.0.0.1", "55439", "/zentric_purge_login",
  ]);
  const [database] = await prisma.$queryRaw<{ name: string; address: string }[]>`
    SELECT current_database() AS name, host(inet_server_addr()) AS address`;
  expect(database).toEqual({ name: "zentric_purge_login", address: "127.0.0.1" });
  const accounts = await prisma.hrUser.findMany();
  expect(accounts).toHaveLength(1);
  const [owner] = accounts;
  expect(owner.isPrimaryAdmin).toBe(true);
  const ip = "127.0.0.1";
  await expect(beginHrLogin(owner.organizationId, owner.email, "invalid-password", ip)).resolves.toBeNull();
  const challenge = await beginHrLogin(owner.organizationId, owner.email, "Synthetic-purge-fixture-only", ip);
  expect(challenge?.status).toBe("MFA_REQUIRED");
  if (challenge?.status !== "MFA_REQUIRED") throw new Error("Synthetic MFA challenge missing.");
  const code = totpCode("JBSWY3DPEHPK3PXP");
  const authenticated = await completeHrMfaLogin(owner.organizationId, challenge.userId, challenge.emailHash, code, ip);
  expect(authenticated?.id).toBe(owner.id);
  await expect(completeHrMfaLogin(owner.organizationId, challenge.userId, challenge.emailHash, code, ip)).resolves.toBeNull();
  await createHrSession(owner.id);
  const session = await getAuthenticatedHrUser();
  expect(session?.user.id).toBe(owner.id);
  expect(session?.roles).toContain("ADMIN");
  await revokeCurrentHrSession();
  await expect(getAuthenticatedHrUser()).resolves.toBeNull();
});
