import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { findValidVerificationToken } from "@/lib/auth/tokens";

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const rawToken = typeof body?.token === "string" ? body.token.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const token = await findValidVerificationToken({ rawToken, purpose: "PARENT_SETUP" });
  if (!token?.parentPlayerEmail) {
    return NextResponse.json({ ok: false, error: "This parent setup link is invalid or expired. Request a new link." }, { status: 400 });
  }

  if (password.length < 10 || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^a-zA-Z0-9\s]/.test(password)) {
    return NextResponse.json({ ok: false, error: "Use at least 10 characters including a capital letter, number, and symbol." }, { status: 400 });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  try {
    const result = await prisma.$transaction(async (tx) => {
      const profile = await tx.playerProfile.findUnique({ where: { email: token.parentPlayerEmail! }, select: { id: true } });
      if (!profile) return { error: "The linked player must finish setting up their account first.", status: 409 };
      const existing = await tx.user.findUnique({ where: { email: token.email }, select: { id: true, role: true, passwordHash: true } });
      if (existing && existing.role !== "PARENT") return { error: "This email is already registered to another account type.", status: 409 };

      const claimed = await tx.verificationToken.updateMany({
        where: { id: token.id, consumedAt: null, expiresAt: { gt: new Date() } },
        data: { consumedAt: new Date() },
      });
      if (!claimed.count) return { error: "This parent setup link has already been used.", status: 409 };

      const parentUser = existing?.passwordHash ? existing : await tx.user.upsert({
        where: { email: token.email },
        create: { email: token.email, role: "PARENT", passwordHash },
        update: { passwordHash },
        select: { id: true },
      });
      const parent = await tx.parentProfile.upsert({
        where: { userId: parentUser.id }, create: { userId: parentUser.id }, update: {}, select: { id: true },
      });
      const linkCount = await tx.parentPlayerLink.count({ where: { parentProfileId: parent.id } });
      await tx.parentPlayerLink.upsert({
        where: { parentProfileId_playerProfileId: { parentProfileId: parent.id, playerProfileId: profile.id } },
        create: { parentProfileId: parent.id, playerProfileId: profile.id, relationship: "Parent", isPrimary: !linkCount },
        update: {},
      });
      return { userId: parentUser.id };
    }, { isolationLevel: "Serializable" });

    if ("error" in result) return NextResponse.json({ ok: false, error: result.error }, { status: result.status });
    return NextResponse.json({ ok: true, userId: result.userId, email: token.email, redirectTo: `/login?role=parent&email=${encodeURIComponent(token.email)}` });
  } catch (err) {
    console.error("Parent setup failed", err);
    return NextResponse.json({ ok: false, error: "Parent setup could not be completed. Try again." }, { status: 500 });
  }
}
