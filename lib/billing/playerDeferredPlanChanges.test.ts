import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ due: vi.fn(), transaction: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { playerPlanUpgrade: { findMany: db.due }, $transaction: db.transaction } }));

import { applyDuePlayerPlanChanges, deferredPlayerPlanQuote } from "./playerDeferredPlanChanges";

const now = new Date("2026-12-03T15:00:00Z");
const periodEnd = new Date("2026-12-15T15:00:00Z");
const paidProfile = {
  id: "player", userId: "user", playerPlanTier: "ALL_AMERICAN" as const,
  playerBillingCadence: "monthly", hasActivePlayerBilling: true, hasActiveTeamBilling: false, playerCancelEffectiveAt: null,
};

describe("effective dates for deferred billing changes", () => {
  it("quotes the lower renewal price and no charge today", () => {
    expect(deferredPlayerPlanQuote(paidProfile, { periodEnd }, { dueDate: periodEnd, amountCents: 4995, cardFeeCents: 150, paymentProcessingAt: null }, "WALK_ON", "DOWNGRADE", now)).toMatchObject({
      effectiveAt: periodEnd.toISOString(), amountCents: 0, monthlyCents: 2495, monthlyFeeCents: 75,
    });
  });

  it("uses the paid period end for cancellation and keeps team billing out of this flow", () => {
    expect(deferredPlayerPlanQuote(paidProfile, { periodEnd }, null, "ALL_AMERICAN", "CANCEL", now)).toMatchObject({ effectiveAt: periodEnd.toISOString(), amountCents: 0, monthlyCents: 0 });
    expect(() => deferredPlayerPlanQuote({ ...paidProfile, hasActiveTeamBilling: true }, { periodEnd }, null, "ALL_AMERICAN", "CANCEL", now)).toThrow("team");
  });
});

describe("applying approved changes before renewal", () => {
  beforeEach(() => vi.resetAllMocks());

  function runWith(change: Record<string, unknown>, renewals: unknown[] = [{ paymentProcessingAt: null }]) {
    const updatePlan = vi.fn();
    const updateRenewals = vi.fn();
    const updateRequest = vi.fn();
    db.due.mockResolvedValue([{ id: "change", playerProfileId: paidProfile.id }]);
    db.transaction.mockImplementation((callback) => callback({
      $queryRaw: vi.fn(),
      playerPlanUpgrade: { findUnique: vi.fn().mockResolvedValue({
        id: "change", fromPlan: "ALL_AMERICAN", toPlan: "WALK_ON", kind: "DOWNGRADE", status: "SCHEDULED", effectiveAt: periodEnd,
        amountCents: 2495, cardFeeCents: 75, playerProfile: paidProfile, ...change,
      }), update: updateRequest },
      playerProfile: { update: updatePlan }, player: { updateMany: vi.fn() },
      publicProfileCache: { deleteMany: vi.fn() },
      playerInvoice: { findMany: vi.fn().mockResolvedValue(renewals), updateMany: updateRenewals },
    }));
    return { updatePlan, updateRenewals, updateRequest };
  }

  it("updates entitlements and the upcoming invoice together on the effective date", async () => {
    const calls = runWith({});
    await applyDuePlayerPlanChanges(periodEnd);
    expect(calls.updatePlan).toHaveBeenCalledWith(expect.objectContaining({ data: { playerPlanTier: "WALK_ON" } }));
    expect(calls.updateRenewals).toHaveBeenCalledWith(expect.objectContaining({ data: { amountCents: 2495, cardFeeCents: 75 } }));
    expect(calls.updateRequest).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "APPROVED" } }));
  });

  it("keeps paid access intact until the effective date and avoids an in-flight charge", async () => {
    const calls = runWith({});
    await applyDuePlayerPlanChanges(now);
    expect(calls.updatePlan).not.toHaveBeenCalled();
    const processing = runWith({}, [{ paymentProcessingAt: periodEnd }]);
    await applyDuePlayerPlanChanges(periodEnd);
    expect(processing.updateRenewals).not.toHaveBeenCalled();
  });

  it("cancels future renewals and archives the profile after the paid period", async () => {
    const calls = runWith({ kind: "CANCEL", playerProfile: { ...paidProfile, playerCancelEffectiveAt: periodEnd } });
    await applyDuePlayerPlanChanges(periodEnd);
    expect(calls.updateRenewals).toHaveBeenCalledWith(expect.objectContaining({ data: { status: "VOID" } }));
    expect(calls.updatePlan).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ hasActivePlayerBilling: false, profileState: "ARCHIVED_NO_ACTIVE_PLAN" }) }));
  });
});
