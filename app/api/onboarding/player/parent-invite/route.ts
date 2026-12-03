// app/api/onboarding/player/parent-invite/route.ts
import { NextResponse } from "next/server";
import { sendPlayerParentInvite } from "@/lib/email/sendPlayerParentInvite";
import { prisma } from "@/lib/prisma";
import { createVerificationToken } from "@/lib/auth/tokens";

function isEmail(v: any) {
  return typeof v === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
}

function normalize(v: any) {
  return String(v ?? "").trim();
}

function normalizeEmail(v: any) {
  return String(v ?? "").trim().toLowerCase();
}

function normalizeBilling(v: any) {
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "annual" || s === "yearly") return "annual";
  return "monthly";
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));

    const plan = normalize(body?.plan);
    const billing = normalizeBilling(body?.billing ?? body?.cadence);
    const playerEmail = normalizeEmail(body?.playerEmail);
    const parentEmail = normalizeEmail(body?.parentEmail);
    const playerFirstName = normalize(body?.playerFirstName ?? body?.firstName);
    const playerLastName = normalize(body?.playerLastName ?? body?.lastName);
    const teamName = normalize(body?.teamName);

    if (!isEmail(playerEmail)) {
      return NextResponse.json(
        { ok: false, error: "Valid player email is required." },
        { status: 400 }
      );
    }

    if (!isEmail(parentEmail)) {
      return NextResponse.json(
        { ok: false, error: "Valid parent email is required." },
        { status: 400 }
      );
    }

    if (playerEmail === parentEmail) {
  return NextResponse.json(
    { ok: false, error: "Parent email must be different from player email." },
    { status: 400 }
  );
}

    const baseUrl =
      process.env.NEXT_PUBLIC_BASE_URL ||
      process.env.NEXT_PUBLIC_APP_URL ||
      "http://localhost:3000";

    const profile = await prisma.playerProfile.findUnique({ where: { email: playerEmail }, select: { data: true } });
    const savedParentEmail = normalizeEmail((profile?.data as { parentEmail?: unknown } | null)?.parentEmail);
    if (savedParentEmail !== parentEmail) return NextResponse.json({ ok: false, error: "No matching parent invitation." }, { status: 404 });

    const { rawToken } = await createVerificationToken({ email: parentEmail, purpose: "PARENT_SETUP", parentPlayerEmail: playerEmail });
    const setupUrl =
      `${baseUrl}/onboarding/parent/password` +
      `?token=${encodeURIComponent(rawToken)}` +
      `&playerEmail=${encodeURIComponent(playerEmail)}` +
      `&playerFirstName=${encodeURIComponent(playerFirstName)}` +
      `&playerLastName=${encodeURIComponent(playerLastName)}` +
      `&plan=${encodeURIComponent(plan || "")}` +
      `&billing=${encodeURIComponent(billing)}`;

    const result = await sendPlayerParentInvite({
      to: parentEmail,
      playerFirstName,
      playerLastName,
      playerEmail,
      plan,
      billing,
      teamName,
    });

    return NextResponse.json({
      ok: true,
      sent: true,
      id: (result as any)?.data?.id ?? null,
      setupUrl,
    });
  } catch (err: any) {
    console.error("[onboarding] parent invite error", {
      message: err?.message || "Unknown error",
      stack: err?.stack || null,
    });

    return NextResponse.json(
      { ok: false, error: err?.message || "Failed" },
      { status: 500 }
    );
  }
}
