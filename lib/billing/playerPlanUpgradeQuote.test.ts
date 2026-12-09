import { describe, expect, it } from "vitest";
import type { PlayerBillingProfile, PlayerInvoice } from "@prisma/client";
import { playerPlanUpgradeQuote } from "@/lib/billing/playerPlanUpgradeQuote";

const monthlyPlayer = {
  playerPlanTier: "WALK_ON" as const,
  playerBillingCadence: "monthly",
  hasActiveTeamBilling: false,
  playerCancelEffectiveAt: null,
  playerBillingStatus: "Active",
  hasActivePlayerBilling: true,
};
const billing = {
  provider: "VALOR",
  providerPaymentRef: "test-token",
  paymentType: "CREDIT",
  last4: "1234",
  updatedAt: new Date("2026-12-01T12:00:00Z"),
} as PlayerBillingProfile;
const renewal = {
  periodStart: new Date("2026-12-01T12:00:00Z"),
  dueDate: new Date("2026-12-31T12:00:00Z"),
  paymentProcessingAt: null,
} as PlayerInvoice;
const today = new Date("2026-12-16T12:00:00Z");

describe("player plan upgrade quote", () => {
  it("prorates the difference and preserves the renewal date", () => {
    expect(playerPlanUpgradeQuote(monthlyPlayer, billing, renewal, "ALL_AMERICAN", today)).toMatchObject({
      amountCents: 1250, cardFeeCents: 38, monthlyCents: 4995, monthlyIncreaseCents: 2500,
      monthlyFeeCents: 150, renewalAt: renewal.dueDate.toISOString(), canCharge: true,
    });
  });

  it("quotes a full first month when moving up from Redshirt without charging", () => {
    const freePlayer = { ...monthlyPlayer, playerPlanTier: "REDSHIRT" as const, hasActivePlayerBilling: false };
    expect(playerPlanUpgradeQuote(freePlayer, null, null, "WALK_ON", today)).toMatchObject({
      amountCents: 2495, cardFeeCents: 0, monthlyCents: 2495, canCharge: false,
    });
  });

  it("identifies ACH and excludes debit card fees", () => {
    expect(playerPlanUpgradeQuote(monthlyPlayer, { ...billing, paymentType: "DEBIT" }, renewal, "ALL_AMERICAN", today)).toMatchObject({ canCharge: true, cardFeeCents: 0, monthlyFeeCents: 0 });
    expect(playerPlanUpgradeQuote(monthlyPlayer, { ...billing, paymentType: "ACH" }, renewal, "ALL_AMERICAN", today).canCharge).toBe(false);
  });

  it("blocks conflicting team, cancellation, and renewal changes", () => {
    expect(() => playerPlanUpgradeQuote({ ...monthlyPlayer, hasActiveTeamBilling: true }, billing, renewal, "ALL_AMERICAN", today)).toThrow();
    expect(() => playerPlanUpgradeQuote({ ...monthlyPlayer, playerCancelEffectiveAt: today }, billing, renewal, "ALL_AMERICAN", today)).toThrow();
    expect(() => playerPlanUpgradeQuote(monthlyPlayer, billing, { ...renewal, paymentProcessingAt: today }, "ALL_AMERICAN", today)).toThrow();
  });
});
