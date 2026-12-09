import type { Plan, PlayerInvoice, PlayerProfile } from "@prisma/client";
import { CARD_PROCESSING_RATE } from "@/lib/billing/constants";
import { getBasePriceCents } from "@/lib/billing/plans";
import { prisma } from "@/lib/prisma";

export type PlanChangeKind = "UPGRADE" | "DOWNGRADE" | "CANCEL";

export function canDowngrade(from: Plan, to: Plan) {
  return (from === "ALL_AMERICAN" && (to === "WALK_ON" || to === "REDSHIRT")) ||
    (from === "WALK_ON" && to === "REDSHIRT");
}

export function deferredPlayerPlanQuote(
  profile: Pick<PlayerProfile, "playerPlanTier" | "hasActivePlayerBilling" | "hasActiveTeamBilling" | "playerCancelEffectiveAt" | "playerBillingCadence">,
  paid: Pick<PlayerInvoice, "periodEnd"> | null,
  renewal: Pick<PlayerInvoice, "dueDate" | "amountCents" | "cardFeeCents" | "paymentProcessingAt"> | null,
  plan: Plan,
  kind: "DOWNGRADE" | "CANCEL",
  now: Date,
) {
  if (profile.hasActiveTeamBilling || profile.playerPlanTier === "TEAM" || profile.playerCancelEffectiveAt) {
    throw new Error("This account already has a cancellation scheduled or billing is managed by a team.");
  }
  if (kind === "DOWNGRADE" && !canDowngrade(profile.playerPlanTier, plan)) throw new Error("Choose a lower-priced individual plan.");
  if (renewal?.paymentProcessingAt) throw new Error("Wait for the current payment attempt to finish.");

  const effectiveAt = paid && paid.periodEnd > now ? paid.periodEnd : new Date(Math.floor(now.getTime() / 60000) * 60000);
  const cadence = profile.playerBillingCadence === "annual" ? "annual" : "monthly";
  const renewalCents = kind === "CANCEL" ? 0 : getBasePriceCents(plan, cadence);
  if (kind === "DOWNGRADE" && renewalCents > 0 && (!profile.hasActivePlayerBilling || !renewal || renewal.dueDate < effectiveAt)) {
    throw new Error("The upcoming renewal needs a billing review before scheduling this downgrade.");
  }
  if (renewal && kind === "DOWNGRADE" && renewalCents > renewal.amountCents) throw new Error("The current renewal has a discount. Review billing before changing to a higher renewal amount.");

  return {
    fromPlan: profile.playerPlanTier, plan, kind, amountCents: 0, cardFeeCents: 0,
    monthlyCents: renewalCents, monthlyFeeCents: renewal?.cardFeeCents ? Math.round(renewalCents * CARD_PROCESSING_RATE) : 0,
    monthlyIncreaseCents: 0, renewalAt: effectiveAt.toISOString(), effectiveAt: effectiveAt.toISOString(),
    canCharge: false, paymentLast4: null, paymentVersion: null, cadence,
  };
}

export async function applyDuePlayerPlanChanges(now: Date) {
  const due = await prisma.playerPlanUpgrade.findMany({
    where: { kind: { in: ["DOWNGRADE", "CANCEL"] }, status: "SCHEDULED", effectiveAt: { lte: now } },
    orderBy: { effectiveAt: "asc" }, take: 100,
  });
  for (const change of due) {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PlayerProfile" WHERE id = ${change.playerProfileId} FOR UPDATE`;
      const request = await tx.playerPlanUpgrade.findUnique({ where: { id: change.id }, include: { playerProfile: true } });
      if (!request || request.status !== "SCHEDULED" || !request.effectiveAt || request.effectiveAt > now) return;
      const profile = request.playerProfile;
      const isCancel = request.kind === "CANCEL";
      const matchingCancellation = isCancel && profile.playerCancelEffectiveAt?.getTime() === request.effectiveAt.getTime();
      if (profile.hasActiveTeamBilling || profile.playerPlanTier !== request.fromPlan || (isCancel ? !matchingCancellation : !!profile.playerCancelEffectiveAt)) {
        await tx.playerPlanUpgrade.update({ where: { id: request.id }, data: { status: "SUPERSEDED" } });
        return;
      }
      const renewals = await tx.playerInvoice.findMany({ where: { playerProfileId: profile.id, status: "UPCOMING" } });
      if (renewals.some((invoice) => invoice.paymentProcessingAt)) return;
      const effectivePlan = isCancel ? "REDSHIRT" : request.toPlan;
      const free = effectivePlan === "REDSHIRT";
      if (!free && (!renewals.length || !profile.hasActivePlayerBilling || request.amountCents == null || request.cardFeeCents == null)) return;
      await tx.playerInvoice.updateMany({
        where: { playerProfileId: profile.id, status: "UPCOMING" },
        data: free ? { status: "VOID" } : { amountCents: request.amountCents!, cardFeeCents: request.cardFeeCents! },
      });
      await tx.playerProfile.update({ where: { id: profile.id }, data: {
        playerPlanTier: effectivePlan,
        ...(isCancel ? { hasActivePlayerBilling: false, playerBillingStatus: "Canceled", profileState: "ARCHIVED_NO_ACTIVE_PLAN" } : free ? { hasActivePlayerBilling: false, playerBillingStatus: "Active" } : {}),
      } });
      if (profile.userId) await tx.player.updateMany({ where: { userId: profile.userId }, data: { plan: effectivePlan } });
      await tx.playerPlanUpgrade.update({ where: { id: request.id }, data: { status: "APPROVED" } });
      if (profile.userId) await tx.publicProfileCache.deleteMany({ where: { userId: profile.userId } });
    });
  }
}
