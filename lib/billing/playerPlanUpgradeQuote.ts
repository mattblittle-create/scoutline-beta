import type { Plan, PlayerBillingProfile, PlayerInvoice, PlayerProfile } from "@prisma/client";
import { CARD_PROCESSING_RATE } from "@/lib/billing/constants";
import { nextMonthlyBillingDate } from "@/lib/billing/monthlyBillingDate";
import { getBasePriceCents } from "@/lib/billing/plans";

export type UpgradePlan = "WALK_ON" | "ALL_AMERICAN";
const dayMs = 86_400_000;

export function isUpgradePlan(plan: unknown): plan is UpgradePlan {
  return plan === "WALK_ON" || plan === "ALL_AMERICAN";
}

export function canUpgrade(from: Plan, to: UpgradePlan) {
  return from === "REDSHIRT" || (from === "WALK_ON" && to === "ALL_AMERICAN");
}

export function playerPlanUpgradeQuote(
  player: Pick<PlayerProfile, "playerPlanTier" | "playerBillingCadence" | "hasActiveTeamBilling" | "playerCancelEffectiveAt" | "playerBillingStatus" | "hasActivePlayerBilling">,
  billing: PlayerBillingProfile | null,
  renewal: PlayerInvoice | null,
  plan: UpgradePlan,
  now: Date,
) {
  if (!canUpgrade(player.playerPlanTier, plan) || player.hasActiveTeamBilling) throw new Error("This plan change is unavailable for the current plan.");
  if (player.playerBillingCadence.toLowerCase() !== "monthly" || player.playerCancelEffectiveAt) {
    throw new Error("This subscription needs a billing review before changing plans.");
  }

  const monthlyCents = getBasePriceCents(plan, "monthly");
  const isFree = player.playerPlanTier === "REDSHIRT";
  if (!isFree && (!renewal || !player.hasActivePlayerBilling || player.playerBillingStatus !== "Active" || renewal.paymentProcessingAt || renewal.dueDate.getTime() - now.getTime() < dayMs)) {
    throw new Error("Wait until the current renewal or payment finishes before changing plans.");
  }

  const renewalAt = renewal?.dueDate ?? nextMonthlyBillingDate(new Date(Math.floor(now.getTime() / dayMs) * dayMs));
  const remainingDays = renewal ? Math.ceil((renewalAt.getTime() - now.getTime()) / dayMs) : 1;
  const periodDays = renewal ? Math.max(1, Math.ceil((renewalAt.getTime() - renewal.periodStart.getTime()) / dayMs)) : 1;
  const monthlyIncreaseCents = monthlyCents - getBasePriceCents(player.playerPlanTier, "monthly");
  const amountCents = isFree ? monthlyCents : Math.round(monthlyIncreaseCents * Math.min(1, remainingDays / periodDays));
  const paymentType = billing?.paymentType?.toUpperCase() ?? "";
  const canCharge = Boolean(billing?.providerPaymentRef && billing.provider === "VALOR" && !/ACH|CHECK/.test(paymentType));
  const cardFeeCents = canCharge && !paymentType.includes("DEBIT") ? Math.round(amountCents * CARD_PROCESSING_RATE) : 0;
  const monthlyFeeCents = canCharge && !paymentType.includes("DEBIT") ? Math.round(monthlyCents * CARD_PROCESSING_RATE) : 0;

  return {
    fromPlan: player.playerPlanTier,
    plan,
    amountCents,
    cardFeeCents,
    monthlyCents,
    monthlyIncreaseCents,
    monthlyFeeCents,
    renewalAt: renewalAt.toISOString(),
    canCharge,
    paymentLast4: billing?.last4 ?? null,
    paymentVersion: billing?.updatedAt.toISOString() ?? null,
  };
}
