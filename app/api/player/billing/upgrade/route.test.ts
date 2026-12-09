import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playerPlanUpgradeQuote } from "@/lib/billing/playerPlanUpgradeQuote";

const mock = vi.hoisted(() => ({
  current: vi.fn(), profile: vi.fn(), request: vi.fn(), transact: vi.fn(),
  charge: vi.fn(), dispatch: vi.fn(),
  persistResult: vi.fn(), paidInvoice: vi.fn(),
}));
vi.mock("@/lib/auth/getCurrentUser", () => ({ getRealUser: mock.current }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  playerPlanUpgrade: { findUnique: mock.request, update: mock.persistResult },
  playerProfile: { findFirst: mock.profile },
  playerInvoice: { findFirst: mock.paidInvoice },
  $transaction: mock.transact,
} }));
vi.mock("@/lib/billing/chargeStoredPaymentMethod", () => ({ chargeStoredPaymentMethod: mock.charge }));
vi.mock("@/lib/notificationEmailDispatch", () => ({ dispatchNotificationEmails: mock.dispatch }));

import { POST } from "./route";

const now = new Date("2026-12-16T12:00:00Z");
const profile = {
  id: "player-profile", userId: "player", email: "player@example.test", updatedAt: now,
  playerPlanTier: "WALK_ON" as const, playerBillingCadence: "monthly", hasActiveTeamBilling: false,
  playerCancelEffectiveAt: null, playerBillingStatus: "Active", hasActivePlayerBilling: true,
  parentLinks: [{ parentProfile: { userId: "parent" } }],
  playerBillingProfile: { provider: "VALOR", providerPaymentRef: "token", paymentType: "DEBIT", last4: "1234", updatedAt: now },
  playerInvoices: [{ id: "renewal", amountCents: 2495, periodStart: new Date("2026-12-01T12:00:00Z"), dueDate: new Date("2026-12-31T12:00:00Z"), paymentProcessingAt: null }],
};
function send(action: string, more: Record<string, unknown> = {}) {
  return POST(new Request("https://example.test/api/player/billing/upgrade", {
    method: "POST", body: JSON.stringify({ action, plan: "ALL_AMERICAN", playerProfileId: profile.id, ...more }),
  }));
}

describe("player plan upgrade approval", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.stubEnv("SC_PLAYER_PLAN_UPGRADES_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_SC_PAYMENTS_DISABLED", "false");
    mock.profile.mockResolvedValue(profile);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it("doesn't allow a player to approve or charge their own upgrade", async () => {
    mock.current.mockResolvedValue({ id: "player", email: profile.email });
    const { quote } = await (await send("quote")).json();
    expect(quote).toMatchObject({ isParent: false, paymentLast4: null, paymentVersion: null });
    expect((await send("approve", { confirmation: quote })).status).toBe(403);
    expect(mock.charge).not.toHaveBeenCalled();
  });

  it("records a pending request and notifies the linked parent without charging", async () => {
    mock.current.mockResolvedValue({ id: "player", email: profile.email });
    const createRequest = vi.fn().mockResolvedValue({ id: "request" });
    const createNotification = vi.fn().mockResolvedValue({ emailDelivery: { id: "mail" } });
    mock.transact.mockImplementation((run) => run({
      playerPlanUpgrade: { findFirst: vi.fn().mockResolvedValue(null), create: createRequest },
      notification: { create: createNotification },
    }));
    const { quote } = await (await send("quote")).json();
    const result = await send("request", { confirmation: quote });
    expect(await result.json()).toMatchObject({ status: "AWAITING_APPROVAL", requestId: "request" });
    expect(createNotification).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: "parent", type: "PARENT_BILLING_ALERT" }) }));
    expect(mock.dispatch).toHaveBeenCalledWith(["mail"]);
    expect(mock.charge).not.toHaveBeenCalled();
  });

  it("requires an exact quote and blocks a second charge when another approval claimed it", async () => {
    mock.current.mockResolvedValue({ id: "parent", email: "parent@example.test" });
    const quote = playerPlanUpgradeQuote(profile, profile.playerBillingProfile as never, profile.playerInvoices[0] as never, "ALL_AMERICAN", now);
    expect((await send("approve", { confirmation: { ...quote, amountCents: 1 } })).status).toBe(409);
    expect(mock.transact).not.toHaveBeenCalled();
    mock.transact.mockResolvedValue(null);
    expect((await send("approve", { confirmation: quote })).status).toBe(409);
    expect(mock.charge).not.toHaveBeenCalled();
  });

  it("charges the parent-approved amount and updates the renewal without moving its due date", async () => {
    mock.current.mockResolvedValue({ id: "parent", email: "parent@example.test" });
    const { quote } = await (await send("quote")).json();
    const updateProfile = vi.fn().mockResolvedValue({ count: 1 });
    const updateRenewal = vi.fn().mockResolvedValue({ count: 1 });
    mock.transact.mockResolvedValueOnce("upgrade").mockImplementationOnce((run) => run({
      playerProfile: { updateMany: updateProfile },
      player: { updateMany: vi.fn() },
      playerInvoice: { create: vi.fn().mockResolvedValue({ id: "paid-invoice" }), updateMany: updateRenewal },
      billingTransaction: { create: vi.fn() },
      billingAuditLog: { create: vi.fn() },
      playerPlanUpgrade: { update: vi.fn() },
    }));
    mock.charge.mockResolvedValue({ ok: true, paymentCompleted: true, status: "APPROVED", transactionId: "tx-id" });
    expect(await (await send("approve", { confirmation: quote })).json()).toMatchObject({ status: "APPROVED", plan: "ALL_AMERICAN" });
    expect(mock.charge).toHaveBeenCalledOnce();
    expect(mock.charge).toHaveBeenCalledWith(expect.objectContaining({ amountCents: 1250, cardFeeCents: 0 }));
    expect(updateProfile).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ playerPlanTier: "ALL_AMERICAN" }) }));
    expect(updateRenewal).toHaveBeenCalledWith(expect.objectContaining({ data: { amountCents: 4995, cardFeeCents: 0 } }));
  });

  it("keeps the claim locked when the payment processor cannot confirm the outcome", async () => {
    mock.current.mockResolvedValue({ id: "parent", email: "parent@example.test" });
    const { quote } = await (await send("quote")).json();
    mock.transact.mockResolvedValueOnce("upgrade");
    mock.charge.mockResolvedValue({ ok: false, status: "UNKNOWN", paymentCompleted: false });
    expect((await send("approve", { confirmation: quote })).status).toBe(409);
    expect(mock.transact).toHaveBeenCalledOnce();
    expect(mock.persistResult).not.toHaveBeenCalled();
  });

  it.each(["DOWNGRADE", "CANCEL"] as const)("requires a parent to approve %s", async (kind) => {
    mock.current.mockResolvedValue({ id: "player", email: profile.email });
    mock.paidInvoice.mockResolvedValue({ periodEnd: profile.playerInvoices[0].dueDate });
    const { quote } = await (await send("quote", { kind, plan: "REDSHIRT" })).json();
    expect(quote).toMatchObject({ kind, amountCents: 0, renewalAt: profile.playerInvoices[0].dueDate.toISOString() });
    expect((await send("approve", { kind, plan: "REDSHIRT", confirmation: quote })).status).toBe(403);
    expect(mock.transact).not.toHaveBeenCalled();
    expect(mock.charge).not.toHaveBeenCalled();
  });

  it.each(["DOWNGRADE", "CANCEL"] as const)("schedules a parent-approved %s for the paid period end without charging", async (kind) => {
    mock.current.mockResolvedValue({ id: "parent", email: "parent@example.test" });
    const effectiveAt = profile.playerInvoices[0].dueDate;
    mock.paidInvoice.mockResolvedValue({ periodEnd: effectiveAt });
    const create = vi.fn();
    const update = vi.fn();
    mock.transact.mockImplementation((run) => run({
      $queryRaw: vi.fn(), playerProfile: { findFirst: vi.fn().mockResolvedValue({ id: profile.id }), update },
      playerInvoice: { findFirst: vi.fn().mockResolvedValue(null) }, playerPlanUpgrade: { create },
    }));
    const { quote } = await (await send("quote", { kind, plan: "REDSHIRT" })).json();
    expect(await (await send("approve", { kind, plan: "REDSHIRT", confirmation: quote })).json()).toMatchObject({ status: "SCHEDULED", effectiveAt: effectiveAt.toISOString() });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ kind, effectiveAt, status: "SCHEDULED", approverUserId: "parent" }) }));
    if (kind === "CANCEL") expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ playerCancelEffectiveAt: effectiveAt }) }));
    else expect(update).not.toHaveBeenCalled();
    expect(mock.charge).not.toHaveBeenCalled();
  });
});
