// app/api/player/billing/cancel/route.ts

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRealUser } from "@/lib/auth/getCurrentUser";



async function resolveCancellationEffectiveAt(playerProfileId: string) {
  const now = new Date();

  const latestPaidInvoice = await prisma.playerInvoice.findFirst({
    where: {
      playerProfileId,
      status: "PAID",
      periodEnd: { gt: now },
    },
    orderBy: { periodEnd: "desc" },
    select: { periodEnd: true },
  });

  if (latestPaidInvoice?.periodEnd) {
    return latestPaidInvoice.periodEnd;
  }

  return now;
}

export async function POST(req: Request) {
  try {
    const user = await getRealUser();
    if (!user) return NextResponse.json({ ok: false, error: "Sign in to manage player billing." }, { status: 401 });
    const body = await req.json().catch(() => ({}));
    const playerProfileId = String(body?.playerProfileId || "").trim();

    if (!playerProfileId) {
      return NextResponse.json(
        { ok: false, error: "Missing playerProfileId" },
        { status: 400 }
      );
    }

    const profile = await prisma.playerProfile.findFirst({
      where: { id: playerProfileId, hasActiveTeamBilling: false, parentLinks: { some: { parentProfile: { userId: user.id } } } },
      select: {
        id: true,
        playerCancelRequestedAt: true,
        playerCancelEffectiveAt: true,
      },
    });

    if (!profile) {
      return NextResponse.json(
        { ok: false, error: "A linked parent must approve cancellation of an individual player plan." },
        { status: 403 }
      );
    }

    const now = new Date();
    const existingEffective = profile.playerCancelEffectiveAt;

    if (existingEffective) {
      return NextResponse.json({
        ok: true,
        effectiveAt: existingEffective,
        message:
          "Cancellation is already scheduled. Future renewals are stopped and access remains active through the current paid billing period.",
      });
    }

    const effectiveAt = await resolveCancellationEffectiveAt(playerProfileId);

    await prisma.playerProfile.update({
      where: { id: playerProfileId },
      data: {
        playerCancelRequestedAt: now,
        playerCancelEffectiveAt: effectiveAt,
      },
    });

    return NextResponse.json({
      ok: true,
      effectiveAt,
      message:
        "Cancellation scheduled. Future renewals are stopped and access remains active through the current paid billing period. ScoutLine does not issue prorated refunds for partial billing periods.",
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || "Failed" },
      { status: 500 }
    );
  }
}
