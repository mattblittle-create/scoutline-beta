import { NextResponse } from "next/server";
import { getRealUser } from "@/lib/auth/getCurrentUser";
import { prisma } from "@/lib/prisma";
import { getBasePriceCents, planTierLabelFromDb } from "@/lib/billing/plans";
import { paymentsDisabled } from "@/lib/billing/paymentsDisabled";
import { canUpgrade, isUpgradePlan, playerPlanUpgradeQuote } from "@/lib/billing/playerPlanUpgradeQuote";
import { chargeStoredPaymentMethod } from "@/lib/billing/chargeStoredPaymentMethod";
import { dispatchNotificationEmails } from "@/lib/notificationEmailDispatch";
import { deferredPlayerPlanQuote, type PlanChangeKind } from "@/lib/billing/playerDeferredPlanChanges";

const requestLifetimeMs = 7 * 86_400_000;

function error(message: string, status = 400) {
  return NextResponse.json({ ok: false, error: message }, { status });
}

export async function POST(req: Request) {
  const user = await getRealUser();
  if (!user) return error("Sign in to change a player plan.", 401);

  const body = await req.json().catch(() => null);
  const action = body?.action;
  const requestId = typeof body?.requestId === "string" ? body.requestId : "";
  const now = new Date();

  try {
    const pending = requestId ? await prisma.playerPlanUpgrade.findUnique({ where: { id: requestId } }) : null;
    if (requestId && !pending) return error("Upgrade request not found.", 404);
    const requestedKind = pending?.kind ?? body?.kind ?? "UPGRADE";
    if (!["UPGRADE", "DOWNGRADE", "CANCEL"].includes(requestedKind)) return error("Unknown plan change.");
    const kind = requestedKind as PlanChangeKind;

    const playerProfileId = pending?.playerProfileId ?? (typeof body?.playerProfileId === "string" ? body.playerProfileId : "");
    const profile = await prisma.playerProfile.findFirst({
      where: {
        ...(playerProfileId ? { id: playerProfileId } : {}),
        OR: [
          { userId: user.id },
          { userId: null, email: user.email },
          ...(playerProfileId ? [{ parentLinks: { some: { parentProfile: { userId: user.id } } } }] : []),
        ],
      },
      include: {
        playerBillingProfile: true,
        playerInvoices: { where: { status: "UPCOMING" }, orderBy: { dueDate: "asc" }, take: 1 },
        parentLinks: {
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          select: { parentProfile: { select: { userId: true } } },
        },
      },
    });
    if (!profile) return error("You don't have billing access for this player.", 403);
    const target = kind === "CANCEL" ? profile.playerPlanTier : pending?.toPlan ?? body?.plan;
    if (!isUpgradePlan(target) && !(kind !== "UPGRADE" && target === "REDSHIRT")) return error("Choose an individual ScoutLine plan.");

    const isParent = profile.parentLinks.some((link) => link.parentProfile.userId === user.id);
    if (action === "status" && pending) {
      const status = pending.status === "AWAITING_APPROVAL" && pending.expiresAt <= now ? "EXPIRED" : pending.status;
      return NextResponse.json({ ok: true, status: pending.kind !== "UPGRADE" && status === "APPROVED" ? "SCHEDULED" : status, kind: pending.kind, effectiveAt: pending.effectiveAt, plan: profile.playerPlanTier, playerProfileId: profile.id });
    }
    if (requestId && !isParent) return error("A linked parent must approve this request.", 403);
    if (pending && (pending.status !== "AWAITING_APPROVAL" || pending.expiresAt <= now || pending.fromPlan !== profile.playerPlanTier)) {
      return error(pending.status === "PROCESSING" ? "This payment is already being processed or reviewed." : "This request is no longer available.", 409);
    }

    const renewal = profile.playerInvoices[0] ?? null;
    const billing = profile.playerBillingProfile;
    let quote;
    try {
      if (kind === "UPGRADE" && isUpgradePlan(target)) {
        quote = playerPlanUpgradeQuote(profile, billing, renewal, target, now);
      } else if (kind !== "UPGRADE") {
        const paid = await prisma.playerInvoice.findFirst({
          where: { playerProfileId: profile.id, status: "PAID", periodEnd: { gt: now } },
          orderBy: { periodEnd: "desc" }, select: { periodEnd: true },
        });
        quote = deferredPlayerPlanQuote(profile, paid, renewal, target, kind, now);
      } else {
        return error("Choose Walk-On or All-American.");
      }
    } catch (err) {
      return error(err instanceof Error ? err.message : "This plan change is unavailable.", 409);
    }
    const approvalEnabled = !isParent || kind !== "UPGRADE" || (!paymentsDisabled() && process.env.SC_PLAYER_PLAN_UPGRADES_ENABLED === "true");
    const visibleQuote = isParent ? quote : { ...quote, paymentLast4: null, paymentVersion: null };
    const publicQuote = { ...visibleQuote, kind, playerProfileId: profile.id, isParent, approvalEnabled, requestId: pending?.id ?? null };
    if (action === "quote") return NextResponse.json({ ok: true, quote: publicQuote });
    if (!approvalEnabled) return error("In-place billing changes are currently unavailable.", 503);

    if (!body?.confirmation || Object.keys(visibleQuote).some((key) => body.confirmation[key] !== visibleQuote[key as keyof typeof visibleQuote])) {
      return NextResponse.json({ ok: false, error: "The price or payment method changed. Review the updated quote before continuing.", quote: publicQuote }, { status: 409 });
    }

    if (action === "request" && !isParent) {
      const recipientId = profile.parentLinks[0]?.parentProfile.userId;
      if (!recipientId) return error("Link a parent account to request a billing change.", 409);
      const requested = await prisma.$transaction(async (tx) => {
        const existing = await tx.playerPlanUpgrade.findFirst({
          where: { playerProfileId: profile.id, kind, toPlan: target, fromPlan: profile.playerPlanTier, status: "AWAITING_APPROVAL", expiresAt: { gt: now } },
          select: { id: true },
        });
        if (existing) return { requestId: existing.id, deliveryId: null };
        const request = await tx.playerPlanUpgrade.create({
          data: { playerProfileId: profile.id, requesterUserId: user.id, fromPlan: profile.playerPlanTier, kind, toPlan: target, expiresAt: new Date(now.getTime() + requestLifetimeMs) },
        });
        const notification = await tx.notification.create({
          data: {
            userId: recipientId,
            type: "PARENT_BILLING_ALERT",
            message: kind === "CANCEL" ? "Your player requested account cancellation. Review the effective date before approving." : `Your player requested a plan change to ${planTierLabelFromDb(target)}. Review the billing details before approving.`,
            data: { parentPlayerProfileId: profile.id, actionPath: `/dashboard/parent/plan-upgrade/${request.id}`, upgradeRequestId: request.id, planChangeKind: kind },
            emailDelivery: { create: {} },
          },
          select: { emailDelivery: { select: { id: true } } },
        });
        return { requestId: request.id, deliveryId: notification.emailDelivery?.id ?? null };
      }, { isolationLevel: "Serializable" });
      if (requested.deliveryId) await dispatchNotificationEmails([requested.deliveryId]);
      return NextResponse.json({ ok: true, status: "AWAITING_APPROVAL", requestId: requested.requestId });
    }

    if (action !== "approve" || !isParent) return error("A linked parent must approve this billing change.", 403);
    if (kind !== "UPGRADE") {
      const effectiveAt = new Date(quote.renewalAt);
      const scheduled = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "PlayerProfile" WHERE id = ${profile.id} FOR UPDATE`;
        const current = await tx.playerProfile.findFirst({ where: {
          id: profile.id, updatedAt: profile.updatedAt, hasActiveTeamBilling: false, playerCancelEffectiveAt: null,
          parentLinks: { some: { parentProfile: { userId: user.id } } },
          planUpgradeRequests: { none: { status: { in: ["PROCESSING", "SCHEDULED"] } } },
        }, select: { id: true } });
        if (!current) return false;
        const inFlight = await tx.playerInvoice.findFirst({ where: { playerProfileId: profile.id, OR: [
          { status: "OPEN" }, { status: { in: ["UPCOMING", "PAST_DUE"] }, paymentProcessingAt: { not: null } },
        ] }, select: { id: true } });
        if (inFlight) return false;
        const approved = { approverUserId: user.id, effectiveAt, status: "SCHEDULED", amountCents: quote.monthlyCents, cardFeeCents: quote.monthlyFeeCents };
        if (pending) {
          const changed = await tx.playerPlanUpgrade.updateMany({ where: { id: pending.id, status: "AWAITING_APPROVAL", expiresAt: { gt: now } }, data: approved });
          if (!changed.count) return false;
        } else {
          await tx.playerPlanUpgrade.create({ data: { ...approved, kind, fromPlan: profile.playerPlanTier, toPlan: target, playerProfileId: profile.id, requesterUserId: user.id, expiresAt: new Date(now.getTime() + requestLifetimeMs) } });
        }
        if (kind === "CANCEL") {
          await tx.playerProfile.update({ where: { id: profile.id }, data: { playerCancelRequestedAt: now, playerCancelEffectiveAt: effectiveAt } });
        }
        return true;
      }, { isolationLevel: "Serializable" });
      if (!scheduled) return error("Billing changed or another payment or plan change is pending. Refresh and review the current details.", 409);
      return NextResponse.json({ ok: true, status: "SCHEDULED", kind, effectiveAt, playerProfileId: profile.id });
    }
    if (!isUpgradePlan(target)) return error("Choose Walk-On or All-American.");
    if (!quote.canCharge || !billing?.providerPaymentRef) return error("A stored credit or debit card is required for an in-place upgrade.", 409);
    if (renewal && renewal.amountCents !== getBasePriceCents(profile.playerPlanTier, "monthly")) {
      return error("This subscription has an adjusted price and needs a billing review before upgrading.", 409);
    }

    const paymentReference = crypto.randomUUID();
    const claim = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PlayerProfile" WHERE id = ${profile.id} FOR UPDATE`;
      const current = await tx.playerProfile.findUnique({ where: { id: profile.id }, include: { playerBillingProfile: true } });
      const linked = await tx.parentPlayerLink.findFirst({ where: { playerProfileId: profile.id, parentProfile: { userId: user.id } }, select: { id: true } });
      if (!current || !linked || current.updatedAt.getTime() !== profile.updatedAt.getTime() || !canUpgrade(current.playerPlanTier, target) || current.playerBillingProfile?.updatedAt.toISOString() !== quote.paymentVersion) return null;
      if (renewal && !await tx.playerInvoice.findFirst({ where: { id: renewal.id, status: "UPCOMING", paymentProcessingAt: null, dueDate: renewal.dueDate, amountCents: renewal.amountCents }, select: { id: true } })) return null;
      if (await tx.playerPlanUpgrade.findFirst({ where: { playerProfileId: profile.id, status: { in: ["PROCESSING", "SCHEDULED"] } }, select: { id: true } })) return null;

      const payment = { status: "PROCESSING", approverUserId: user.id, amountCents: quote.amountCents, cardFeeCents: quote.cardFeeCents, paymentReference };
      if (pending) {
        const changed = await tx.playerPlanUpgrade.updateMany({ where: { id: pending.id, status: "AWAITING_APPROVAL", expiresAt: { gt: now } }, data: payment });
        return changed.count ? pending.id : null;
      }
      const upgrade = await tx.playerPlanUpgrade.create({ data: { ...payment, playerProfileId: profile.id, requesterUserId: user.id, fromPlan: profile.playerPlanTier, toPlan: target, expiresAt: new Date(now.getTime() + requestLifetimeMs) } });
      return upgrade.id;
    }, { isolationLevel: "Serializable" });
    if (!claim) return error("This upgrade is already being processed or the billing details changed.", 409);

    const result = await chargeStoredPaymentMethod({
      provider: billing.provider,
      paymentType: billing.paymentType,
      token: billing.providerPaymentRef,
      invoiceNumber: paymentReference,
      amountCents: quote.amountCents,
      cardFeeCents: quote.cardFeeCents,
      description: `ScoutLine upgrade to ${planTierLabelFromDb(target)}`,
      email: profile.email,
    });
    if (!result.ok || !result.paymentCompleted || result.status !== "APPROVED" || !result.transactionId) {
      if (result.skipped || result.status === "FAILED") {
        await prisma.playerPlanUpgrade.update({ where: { id: claim }, data: { status: "FAILED" } });
        return error("The payment did not complete. Your plan has not changed.", 402);
      }
      return error("Payment confirmation is pending review. Please don't submit another payment.", 409);
    }

    await prisma.playerPlanUpgrade.update({ where: { id: claim }, data: { processorTransactionId: result.transactionId } });
    const nextDue = new Date(quote.renewalAt);
    await prisma.$transaction(async (tx) => {
      const changed = await tx.playerProfile.updateMany({
        where: { id: profile.id, playerPlanTier: profile.playerPlanTier, hasActiveTeamBilling: false, playerCancelEffectiveAt: null },
        data: { playerPlanTier: target, playerBillingStatus: "Active", hasActivePlayerBilling: true },
      });
      if (!changed.count) throw new Error("Player billing changed after payment approval.");
      if (profile.userId) await tx.player.updateMany({ where: { userId: profile.userId }, data: { plan: target } });
      const invoice = await tx.playerInvoice.create({ data: {
        playerProfileId: profile.id, status: "PAID", cadence: "monthly", periodStart: now, periodEnd: nextDue,
        invoiceDate: now, dueDate: now, amountCents: quote.amountCents, cardFeeCents: quote.cardFeeCents,
        amountPaidCents: quote.amountCents + quote.cardFeeCents, paidAt: now, externalId: paymentReference,
        processorTransactionId: result.transactionId, processorResponseCode: result.responseCode,
      } });
      await tx.billingTransaction.create({ data: {
        invoiceId: invoice.id, playerProfileId: profile.id, provider: billing.provider,
        transactionType: "PLAN_UPGRADE", transactionStatus: "APPROVED", providerReference: paymentReference,
        providerTransactionId: result.transactionId, amountCents: quote.amountCents, cardFeeCents: quote.cardFeeCents,
        approvalCode: result.approvalCode, responseCode: result.responseCode, receiptUrl: result.receiptUrl,
      } });
      await tx.billingAuditLog.create({ data: {
        actorType: "PARENT", actorId: user.id, targetType: "PLAYER_PROFILE", targetId: profile.id,
        eventType: "PLAN_UPGRADE_APPROVED", message: `Plan upgraded to ${planTierLabelFromDb(target)}.`,
        metadata: { upgradeId: claim, invoiceId: invoice.id, fromPlan: profile.playerPlanTier, toPlan: target },
      } });
      const renewalAmounts = { amountCents: quote.monthlyCents, cardFeeCents: quote.monthlyFeeCents };
      if (renewal) {
        const updated = await tx.playerInvoice.updateMany({ where: { id: renewal.id, status: "UPCOMING", paymentProcessingAt: null }, data: renewalAmounts });
        if (!updated.count) throw new Error("Renewal changed after payment approval.");
      } else {
        await tx.playerInvoice.create({ data: { playerProfileId: profile.id, status: "UPCOMING", cadence: "monthly", periodStart: now, periodEnd: nextDue, invoiceDate: now, dueDate: nextDue, ...renewalAmounts } });
      }
      await tx.playerPlanUpgrade.update({ where: { id: claim }, data: { status: "APPROVED" } });
    }, { isolationLevel: "Serializable" });

    return NextResponse.json({ ok: true, status: "APPROVED", plan: target, playerProfileId: profile.id });
  } catch (err) {
    console.error("Player plan upgrade error", err);
    return error("The upgrade could not be finished. Check your billing status before retrying.", 409);
  }
}
