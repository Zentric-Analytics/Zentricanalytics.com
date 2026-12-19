import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hashOpaqueToken } from "@/lib/hr/auth/crypto";

const input = z.object({ token: z.string().min(40).max(256) });

export async function POST(request: NextRequest) {
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ accepted: false }, { status: 400, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  const now = new Date();
  const token = await prisma.hrPasswordResetToken.findFirst({ where: {
    tokenHash: hashOpaqueToken(parsed.data.token), status: "ACTIVE", usedAt: null, expiresAt: { gt: now },
    user: { status: "ACTIVE", deletedAt: null },
  }, select: { id: true } });
  if (!token) return NextResponse.json({ accepted: false }, { status: 400, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  // Validation only: no token is consumed until explicit successful form submit.
  const response = NextResponse.json({ accepted: true }, { headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  response.cookies.set("za_hr_reset", parsed.data.token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", maxAge: 1800, path: "/hr/password-reset" });
  return response;
}
