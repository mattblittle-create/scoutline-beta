import { nextMonthlyBillingDate } from "@/lib/billing/monthlyBillingDate";
// app/api/payments/valor/create-checkout/route.ts

import { NextRequest, NextResponse } from "next/server";
import { InvoiceStatus, Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createPaymentCheckout } from "@/lib/payments/createCheckout";

import {
  PaymentMethod,
  PaymentMethodKind,
} from "@/lib/payments/types";

import { centsToDecimalString } from "@/lib/billing/money";

import {
  PLAYER_BILLING_CADENCE,
  PLAYER_BILLING_STATUS,
} from "@/lib/billing/constants";

function getBaseUrl() {
  return (
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://www.myscoutline.com"
  ).replace(/\/$/, "");
}

function normalizePlan(value: string): Plan {
  const v = value.trim().toUpperCase();
  if (v === "WALK_ON") return Plan.WALK_ON;
  if (v === "ALL_AMERICAN") return Plan.ALL_AMERICAN;
  throw new Error("Invalid plan");
}

function normalizePaymentMethod(
  value: unknown
): PaymentMethodKind {
  if (value === PaymentMethod.DEBIT) return PaymentMethod.DEBIT;
  if (value === PaymentMethod.CARD) {
    return PaymentMethod.CARD;
  }

  if (value === PaymentMethod.ACH) {
    return PaymentMethod.ACH;
  }

  throw new Error("Invalid payment method");
}

function normalizeCadence(
  value: unknown
) {
  // Annual is intentionally disabled for underwriting.
  if (
    value ===
    PLAYER_BILLING_CADENCE.MONTHLY
  ) {
    return PLAYER_BILLING_CADENCE.MONTHLY;
  }

  throw new Error("Invalid cadence");
}



import { calculateActivationSummary } from "@/lib/billing/calculateActivationSummary";
import { getRealUser } from "@/lib/auth/getCurrentUser";

export async function POST(req: NextRequest) {
  let checkoutInvoiceId: string | null = null;
  try {
    const {
      plan,
      cadence: rawCadence,
      discountCode,
      playerProfileId,
      paymentMethod,
      retryReference,
    } = await req.json();

const cadence = normalizeCadence(rawCadence);
const normalizedPlan = normalizePlan(plan);
if (paymentMethod === PaymentMethod.ACH) {
  return NextResponse.json({ error: "Bank-account payments are no longer available. Use a debit or credit card." }, { status: 410 });
}
const normalizedPaymentMethod = normalizePaymentMethod(paymentMethod);

    if (!playerProfileId || typeof playerProfileId !== "string") {
      return NextResponse.json(
        { error: "Missing playerProfileId." },
        { status: 400 }
      );
    }

    const baseUrl = getBaseUrl();
    const user = await getRealUser();
    if (!user) return NextResponse.json({ error: "Sign in to continue to checkout." }, { status: 401 });

    const profile = await prisma.playerProfile.findUnique({
      where: { id: playerProfileId },
      include: { user: true },
    });

    if (!profile) {
      return NextResponse.json(
        { error: "Player profile not found." },
        { status: 404 }
      );
    }

    if (profile.userId !== user.id) return NextResponse.json({ error: "Player checkout is restricted to the account owner." }, { status: 403 });
    if (profile.hasActivePlayerBilling || profile.hasActiveTeamBilling || (profile.requestedPlayerPlanTier ?? profile.playerPlanTier) === "REDSHIRT") {
      return NextResponse.json({ error: "Sign in and use the plan change flow for this player account." }, { status: 409 });
    }

    if (retryReference) {
      const previous = await prisma.playerInvoice.findFirst({
        where: { externalId: String(retryReference), playerProfileId: profile.id },
      });
      if (!previous || !["PAST_DUE", "VOID"].includes(previous.status) || previous.amountPaidCents !== 0) {
        return NextResponse.json({ error: "Payment is approved or still being verified. Do not retry yet." }, { status: 409 });
      }
    }

    const isTestDiscount = String(discountCode ?? "").trim().toUpperCase() === "SCOUTLINE1TEST";
    const testUser = isTestDiscount ? user : null;
    if (isTestDiscount && (
      !testUser || testUser.id !== profile.user?.id ||
      testUser.email.trim().toLowerCase() !== "braden.little2@gmail.com"
    )) {
      return NextResponse.json({ error: "Test discount is unavailable for this account." }, { status: 403 });
    }
    const summary = calculateActivationSummary({
      plan: normalizedPlan, cadence, discountCode,
      paymentMethod: normalizedPaymentMethod,
      accountEmail: testUser?.email,
    });

if (summary.finalPrice <= 0) {
  return NextResponse.json(
    { error: "Free flow — skip checkout." },
    { status: 400 }
  );
}

const reference = `sc_${crypto.randomUUID().replace(/-/g, "").slice(0, 22)}`;

const now = new Date();
const periodEnd = nextMonthlyBillingDate(now);

const checkout = await prisma.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT id FROM "PlayerProfile" WHERE id = ${profile.id} FOR UPDATE`;
  const current = await tx.playerProfile.findUnique({ where: { id: profile.id }, select: { userId: true, hasActivePlayerBilling: true, hasActiveTeamBilling: true } });
  if (current?.userId !== user.id || current.hasActivePlayerBilling || current.hasActiveTeamBilling) return null;
  const pending = await tx.playerInvoice.findFirst({ where: { playerProfileId: profile.id, status: "OPEN" } });
  if (pending) return { invoice: pending, reused: true };
  const created = await tx.playerInvoice.create({ data: {
    playerProfileId: profile.id, requestedPlanTier: normalizedPlan, status: InvoiceStatus.OPEN, cadence,
    periodStart: now, periodEnd, invoiceDate: now, dueDate: now,
    amountCents: summary.discountedPrice, cardFeeCents: summary.surchargeAmount, amountPaidCents: 0, externalId: reference,
  } });
  await tx.playerProfile.update({ where: { id: profile.id }, data: {
    playerBillingStatus: PLAYER_BILLING_STATUS.PENDING, requestedPlayerPlanTier: normalizedPlan,
  } });
  return { invoice: created, reused: false };
});
if (!checkout) return NextResponse.json({ error: "This player already has an active plan." }, { status: 409 });
const { invoice } = checkout;
if (checkout.reused) {
  if (invoice.hostedUrl && invoice.externalId && invoice.requestedPlanTier === normalizedPlan && invoice.amountCents === summary.discountedPrice && invoice.cardFeeCents === summary.surchargeAmount) {
    return NextResponse.json({ ok: true, checkoutUrl: invoice.hostedUrl, reference: invoice.externalId });
  }
  return NextResponse.json({ error: "A checkout is already open. Finish it before starting a different checkout." }, { status: 409 });
}
checkoutInvoiceId = invoice.id;

    const successUrl =
      `${baseUrl}/api/payments/valor/return?success=1` +
      `&ref=${encodeURIComponent(reference)}` +
      `&plan=${encodeURIComponent(plan)}` +
      `&cadence=${encodeURIComponent(cadence)}`;

    const failureUrl =
      `${baseUrl}/api/payments/valor/return?failure=1` +
      `&ref=${encodeURIComponent(reference)}` +
      `&plan=${encodeURIComponent(plan)}` +
      `&cadence=${encodeURIComponent(cadence)}`;

    const redirectUrl =
      `${baseUrl}/api/payments/valor/return` +
      `?ref=${encodeURIComponent(reference)}` +
      `&plan=${encodeURIComponent(plan)}` +
      `&cadence=${encodeURIComponent(cadence)}`;

const discountReturnParam = discountCode ? `&discountCode=${encodeURIComponent(String(discountCode))}` : "";
const checkoutResult = await createPaymentCheckout({
  paymentMethod: normalizedPaymentMethod,

  reference,

// Valor expects the base transaction amount and added card fee
// as separate values. Do not include the surcharge in amountCents.
amountCents: summary.discountedPrice,
surchargeCents: summary.surchargeAmount,

  description: `ScoutLine ${plan} ${cadence}`,
  customerName: profile.user?.name || "ScoutLine Player",
  customerEmail: profile.email,

  redirectUrl: redirectUrl + discountReturnParam,
  successUrl: successUrl + discountReturnParam,
  failureUrl: failureUrl + discountReturnParam,
});

if (!checkoutResult.ok || !checkoutResult.checkoutUrl) {
  await prisma.playerInvoice.updateMany({ where: { id: invoice.id, status: "OPEN" }, data: { status: "VOID" } });
  return NextResponse.json(
    {
      error:
        checkoutResult.error ||
        "Failed to create payment checkout.",
      code:
        checkoutResult.code ||
        "CHECKOUT_CREATION_FAILED",
      provider: checkoutResult.provider,
    },
    {
      status:
        checkoutResult.code === "ACH_NOT_CONFIGURED"
          ? 503
          : 500,
    }
  );
}

const checkoutUrl = checkoutResult.checkoutUrl;

await prisma.playerInvoice.update({
  where: { id: invoice.id },
  data: {
    hostedUrl: checkoutUrl,
  },
});

return NextResponse.json({
  ok: true,
  checkoutUrl,
  reference,
  provider: checkoutResult.provider,
  paymentMethod: normalizedPaymentMethod,

  subtotal: centsToDecimalString(summary.discountedPrice),
  surcharge: centsToDecimalString(summary.surchargeAmount),
  amount: centsToDecimalString(summary.finalPrice),
});
  } catch (err) {
    if (checkoutInvoiceId) {
      await prisma.playerInvoice.updateMany({ where: { id: checkoutInvoiceId, status: "OPEN", hostedUrl: null }, data: { status: "VOID" } }).catch(() => {});
    }
    console.error("VALOR_CHECKOUT_ERROR", err);

    return NextResponse.json(
      { error: "Failed to create checkout." },
      { status: 500 }
    );
  }
}
