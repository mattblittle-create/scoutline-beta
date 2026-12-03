import { nextMonthlyBillingDate } from "@/lib/billing/monthlyBillingDate";
// app/api/player/billing/payment-portal/route.ts

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createBillingAuditLog } from "@/lib/billing/billingAudit";
import { getRealUser } from "@/lib/auth/getCurrentUser";

import {
  CARD_PROCESSING_RATE,
} from "@/lib/billing/constants";

import {
  centsToDecimalString,
  normalizeCents,
} from "@/lib/billing/money";

export const dynamic = "force-dynamic";

type ReturnTo = "onboarding" | "player-dashboard";
type Cadence = "monthly" | "annual";
type PlayerPlan = "REDSHIRT" | "WALK_ON" | "ALL_AMERICAN";

const BASE_PRICE_CENTS: Record<Cadence, Record<PlayerPlan, number>> = {
  monthly: { REDSHIRT: 0, WALK_ON: 2495, ALL_AMERICAN: 4995 },
  annual: { REDSHIRT: 0, WALK_ON: 26500, ALL_AMERICAN: 51000 },
};

function getBaseUrl() {
  return (process.env.NEXT_PUBLIC_APP_URL || "https://www.myscoutline.com").replace(/\/$/, "");
}

function getReturnPath(returnTo: ReturnTo) {
  return returnTo === "player-dashboard"
    ? "/dashboard/player/profile"
    : "/onboarding/player/billing";
}



function addYears(date: Date, years: number) {
  const next = new Date(date);
  next.setFullYear(next.getFullYear() + years);
  return next;
}

function getCardFeeCents(amountCents: number) {
  return normalizeCents(
    amountCents * CARD_PROCESSING_RATE
  );
}

async function calculatePlayerTotalDue(playerProfileId: string) {
  const profile = await prisma.playerProfile.findUnique({
    where: { id: playerProfileId },
    include: { user: true },
  });

  if (!profile) return null;

  const cadence =
    String(profile.playerBillingCadence || "monthly").toLowerCase() === "annual"
      ? "annual"
      : "monthly";

  const rawPlan = String(profile.playerPlanTier || "WALK_ON").toUpperCase();
  const planTier: PlayerPlan =
    rawPlan === "REDSHIRT" || rawPlan === "WALK_ON" || rawPlan === "ALL_AMERICAN"
      ? rawPlan
      : "WALK_ON";

  const baseAmountCents = BASE_PRICE_CENTS[cadence][planTier];
  const p: any = prisma;

  const activeApp =
    p.discountApplication?.findFirst
      ? await p.discountApplication.findFirst({
          where: {
            targetType: "PLAYER",
            targetId: playerProfileId,
            status: "ACTIVE",
            OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }],
          },
          include: { discountCode: true },
        })
      : null;

  let totalCents = baseAmountCents;
  const discountType = activeApp?.discountCode?.type ?? null;
  const discountValue = activeApp?.discountCode?.value ?? null;

  if (discountType && typeof discountValue === "number") {
    switch (String(discountType)) {
      case "PERCENT":
        totalCents = Math.max(
  0,
  baseAmountCents -
    normalizeCents(
      (
        baseAmountCents *
        Math.max(
          0,
          Math.min(100, discountValue)
        )
      ) / 100
    )
);
        break;
      case "FIXED":
        totalCents = Math.max(0, baseAmountCents - Math.max(0, discountValue));
        break;
      case "FREE_TRIAL":
        totalCents = 0;
        break;
      case "OVERRIDE_PRICE":
        totalCents = Math.max(0, discountValue);
        break;
    }
  }

  return { profile, cadence, planTier, baseAmountCents, totalCents };
}

async function createPlayerPaymentPortal(args: {
  playerProfileId: string;
  invoiceId?: string | null;
  returnTo?: ReturnTo;
}) {
  const playerProfileId = args.playerProfileId;
  const user = await getRealUser();
  if (!user) return NextResponse.json({ ok: false, error: "Sign in to continue to billing." }, { status: 401 });
  const authorizedProfile = await prisma.playerProfile.findFirst({
    where: { id: playerProfileId, OR: [
      { userId: user.id },
      { userId: null, email: user.email },
      { parentLinks: { some: { parentProfile: { userId: user.id } } } },
    ] },
    select: { id: true },
  });
  if (!authorizedProfile) return NextResponse.json({ ok: false, error: "Billing access denied." }, { status: 403 });
  const returnTo = args.returnTo || "player-dashboard";

  const billing = await calculatePlayerTotalDue(playerProfileId);

  if (!billing?.profile) {
    return NextResponse.json({ ok: false, error: "Player profile not found." }, { status: 404 });
  }

  const existingInvoice = args.invoiceId
    ? await prisma.playerInvoice.findFirst({
        where: {
          id: args.invoiceId,
          playerProfileId,
        },
      })
    : null;

  const amountCents = existingInvoice?.amountCents ?? billing.totalCents;
  const cardFeeCents =
    existingInvoice?.cardFeeCents && existingInvoice.cardFeeCents > 0
      ? existingInvoice.cardFeeCents
      : getCardFeeCents(amountCents);

  const totalChargeCents = amountCents + cardFeeCents;

  if (totalChargeCents <= 0) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "There is no balance due for this plan. Payment method update without a charge requires Valor tokenization/card-on-file setup.",
      },
      { status: 400 }
    );
  }

  const baseHpp = process.env.VALOR_HPP_BASE_URL;
  if (!baseHpp) {
    return NextResponse.json({ ok: false, error: "Missing VALOR_HPP_BASE_URL." }, { status: 500 });
  }

  const baseUrl = getBaseUrl();
  const now = new Date();
  const reference = existingInvoice?.externalId || `sc_${Date.now()}`;
  const returnPath = getReturnPath(returnTo);

  if (existingInvoice) {
    await prisma.playerInvoice.update({
      where: { id: existingInvoice.id },
      data: {
        externalId: reference,
        cardFeeCents,
      },
    });
  } else {
    const periodEnd =
      billing.cadence === "annual" ? addYears(now, 1) : nextMonthlyBillingDate(now);

    await prisma.playerInvoice.create({
      data: {
        playerProfileId,
        externalId: reference,
        status: "OPEN",
        cadence: billing.cadence,
        periodStart: now,
        periodEnd,
        invoiceDate: now,
        dueDate: periodEnd,
        amountCents,
        cardFeeCents,
        amountPaidCents: 0,
      },
    });
  }

  const successUrl =
    `${baseUrl}/api/payments/valor/return?returnTo=${encodeURIComponent(returnTo)}` +
    `&ref=${encodeURIComponent(reference)}` +
    `&playerProfileId=${encodeURIComponent(playerProfileId)}` +
    `&recovery=1`;

  const failureUrl = successUrl;

  const params = new URLSearchParams({
    appid: process.env.VALOR_APP_ID || "",
    appkey: process.env.VALOR_APP_KEY || "",
    epi: process.env.VALOR_EPI || "",
    txn_type: "sale",
    amount:
      centsToDecimalString(amountCents),
    invoicenumber: reference,
    orderdescription: `ScoutLine ${billing.planTier} ${billing.cadence} billing`,
    tax: "0.00",
    surcharge:
      centsToDecimalString(cardFeeCents),
    ignore_surcharge_calc: "1",
    epage: "1",
    customer_name: billing.profile.user?.name || "ScoutLine Player",
    shipping_country: "US",
    success_url: successUrl,
    failure_url: failureUrl,
    redirect_url: successUrl,
  });

  const joiner = baseHpp.includes("?") ? "&" : "?";
  const setupUrl = `${baseHpp}${joiner}${params.toString()}`;

  const valorRes = await fetch(setupUrl, {
    method: "GET",
    cache: "no-store",
  });

  const valorJson = await valorRes.json().catch(() => null);

  if (!valorRes.ok || !valorJson?.url) {
    console.error("VALOR_PLAYER_BILLING_SETUP_ERROR", {
      status: valorRes.status,
      response: valorJson,
    });

    return NextResponse.json(
      {
        ok: false,
        error:
          valorJson?.desc ||
          valorJson?.msg ||
          valorJson?.mesg ||
          "Valor did not return a hosted payment URL.",
      },
      { status: 502 }
    );
  }

  await createBillingAuditLog({
  actorType: "SYSTEM",
  targetType: "PLAYER_PROFILE",
  targetId: playerProfileId,
  eventType: args.invoiceId
    ? "PAYMENT_RECOVERY_PORTAL_CREATED"
    : "PAYMENT_PORTAL_CREATED",
  message: args.invoiceId
    ? `Payment recovery portal created for invoice ${reference}.`
    : `Player payment portal created for invoice ${reference}.`,
  metadata: {
    playerProfileId,
    invoiceId: existingInvoice?.id || null,
    reference,
    amountCents,
    cardFeeCents,
    totalChargeCents,
    returnTo,
  },
});

  return NextResponse.json({
    ok: true,
    url: String(valorJson.url),
    uid: valorJson?.uid ? String(valorJson.uid) : null,
    reference,
    invoiceId: existingInvoice?.id || null,
    amountCents,
    cardFeeCents,
    totalChargeCents,
  });
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;

  const playerProfileId = String(sp.get("playerProfileId") || "").trim();
  const invoiceId = String(sp.get("invoiceId") || "").trim();
  const returnTo: ReturnTo =
    sp.get("returnTo") === "onboarding" ? "onboarding" : "player-dashboard";

  if (!playerProfileId) {
    return NextResponse.json({ ok: false, error: "Missing playerProfileId." }, { status: 400 });
  }

  return createPlayerPaymentPortal({
    playerProfileId,
    invoiceId: invoiceId || null,
    returnTo,
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();

    const playerProfileId = body?.playerProfileId;
    const invoiceId = body?.invoiceId;
    const returnTo: ReturnTo =
      body?.returnTo === "player-dashboard" ? "player-dashboard" : "onboarding";

    if (!playerProfileId || typeof playerProfileId !== "string") {
      return NextResponse.json({ ok: false, error: "Missing playerProfileId." }, { status: 400 });
    }

    return createPlayerPaymentPortal({
      playerProfileId,
      invoiceId: typeof invoiceId === "string" ? invoiceId : null,
      returnTo,
    });
  } catch (err) {
    console.error("PLAYER_PAYMENT_PORTAL_ERROR", err);

    return NextResponse.json(
      { ok: false, error: "Could not open payment portal." },
      { status: 500 }
    );
  }
}
