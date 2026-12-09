// app/api/player/billing/update/route.ts

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAdminContext } from "@/lib/admin/getAdminContext";

const ALLOWED_PLANS = new Set(["REDSHIRT", "WALK_ON", "ALL_AMERICAN"]);
const ALLOWED_CADENCE = new Set(["monthly"]);

export async function POST(req: Request) {
  try {
    const admin = await getAdminContext();
    if (!admin.ok || !admin.roles.some((role) => role === "SCOUTLINE_ADMIN" || role === "BILLING_ADMIN")) {
      return NextResponse.json({ ok: false, error: "Use the approved plan upgrade flow." }, { status: 403 });
    }
    const body = await req.json().catch(() => ({}));
    const playerProfileId = String(body?.playerProfileId || "").trim();
    const planTier = String(body?.planTier || "").trim();
    const billingCadence = "monthly";

    if (!playerProfileId) return NextResponse.json({ ok: false, error: "playerProfileId required" }, { status: 400 });
    if (!ALLOWED_PLANS.has(planTier)) return NextResponse.json({ ok: false, error: "Invalid planTier" }, { status: 400 });
    if (!ALLOWED_CADENCE.has(billingCadence)) return NextResponse.json({ ok: false, error: "Invalid billingCadence" }, { status: 400 });

    await prisma.playerProfile.update({
      where: { id: playerProfileId },
      data: {
        playerPlanTier: planTier as any,
        playerBillingCadence: billingCadence,
      },
    });

// Keep Player.plan in sync with billing/profile plan tier.
// Public profile visibility reads Player.plan, so this must match.
const profile = await prisma.playerProfile.findUnique({
  where: { id: playerProfileId },
  select: { email: true },
});

if (profile?.email) {
  const user = await prisma.user.findFirst({
    where: { email: { equals: profile.email.toLowerCase(), mode: "insensitive" } },
    select: { id: true },
  });

  if (user?.id) {
    const nextPlan =
      planTier === "REDSHIRT" || planTier === "WALK_ON" || planTier === "ALL_AMERICAN"
        ? planTier
        : "REDSHIRT";

    await prisma.player.updateMany({
      where: { userId: user.id },
      data: { plan: nextPlan as any },
    });
  }
}

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Failed" }, { status: 500 });
  }
}
