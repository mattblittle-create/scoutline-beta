import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ user: vi.fn(), profile: vi.fn(), invoice: vi.fn(), debit: vi.fn(), checkout: vi.fn(), transaction: vi.fn(), saveCheckout: vi.fn() }));
vi.mock("@/lib/auth/getCurrentUser", () => ({ getCurrentUser: mocks.user, getRealUser: mocks.user }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: mocks.transaction, playerProfile: { findUnique: mocks.profile }, playerInvoice: { findFirst: mocks.invoice, update: mocks.saveCheckout } } }));
vi.mock("@prisma/client", async importOriginal => {
  const actual = await importOriginal<typeof import("@prisma/client")>();
  return { ...actual, PrismaClient: class { playerProfile = { findUnique: mocks.profile }; playerInvoice = { findFirst: mocks.invoice }; } };
});
vi.mock("@/lib/payments/createCheckout", () => ({ createPaymentCheckout: mocks.checkout }));
vi.mock("@/lib/payments/providerRegistry", () => ({ getPaymentProviderForMethod: () => ({ createInitialAchDebit: mocks.debit }) }));
import { POST as summary } from "@/app/api/player/billing/activation-summary/route";
import { POST as ach } from "@/app/api/payments/clearent/ach/debit/route";
import { POST as card } from "@/app/api/payments/valor/create-checkout/route";
function request(extra = {}) {
  return new NextRequest("http://localhost/test", { method: "POST", body: JSON.stringify({
    plan: "WALK_ON", cadence: "monthly", discountCode: "SCOUTLINE1TEST", paymentMethod: "card",
    playerProfileId: "test-profile", mobileJwt: "test-token", accountHolderName: "Test User", accountType: "Checking",
    ...extra,
  }) });
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.profile.mockResolvedValue({ id: "test-profile", userId: "owner", requestedPlayerPlanTier: "WALK_ON", user: { id: "owner", email: "braden.little2@gmail.com" } });
});
describe("production test discount account enforcement", () => {
  it.each([null, { id: "other", email: "other@example.com" }])("ignores spoofed quote email for %j", async user => {
    mocks.user.mockResolvedValue(user);
    expect(await (await summary(request({ accountEmail: "braden.little2@gmail.com" }))).json())
      .toMatchObject({ discountedPrice: 2495, finalPrice: 2570 });
  });
  it("quotes authorized card price with 3% fee", async () => {
    mocks.user.mockResolvedValue({ id: "owner", email: "braden.little2@gmail.com" });
    expect(await (await summary(request())).json()).toMatchObject({ discountedPrice: 100, finalPrice: 103 });
  });
  it.each([card])("blocks checkout without an authorized profile owner", async handler => {
    mocks.user.mockResolvedValue({ id: "other", email: "braden.little2@gmail.com" });
    expect((await handler(request())).status).toBe(403);
    expect(mocks.debit).not.toHaveBeenCalled();
    expect(mocks.checkout).not.toHaveBeenCalled();
  });
});

describe("card checkout manual retry guard",()=>{
 it.each(["OPEN","PAID","UPCOMING"])("cannot retry a %s invoice",async status=>{
  mocks.user.mockResolvedValue({ id: "owner", email: "braden.little2@gmail.com" });
  mocks.invoice.mockResolvedValue({status,amountPaidCents:status==="PAID"?103:0});
  expect((await card(request({retryReference:"previous"}))).status).toBe(409);
  expect(mocks.checkout).not.toHaveBeenCalled();
 });
});

it("records the selected paid tier without granting access when checkout opens", async () => {
  mocks.user.mockResolvedValue({ id: "owner", email: "owner@example.com" });
  const createInvoice = vi.fn().mockResolvedValue({ id: "invoice" });
  const updateProfile = vi.fn();
  mocks.transaction.mockImplementation((run) => run({
    $queryRaw: vi.fn(),
    playerProfile: { findUnique: vi.fn().mockResolvedValue({ userId: "owner" }), update: updateProfile },
    playerInvoice: { findFirst: vi.fn().mockResolvedValue(null), create: createInvoice },
  }));
  mocks.checkout.mockResolvedValue({ ok: true, checkoutUrl: "https://checkout.example.test" });
  expect((await card(request({ discountCode: "", plan: "ALL_AMERICAN" }))).status).toBe(200);
  expect(createInvoice).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ requestedPlanTier: "ALL_AMERICAN", status: "OPEN" }) }));
  const data = updateProfile.mock.calls[0][0].data;
  expect(data).toMatchObject({ requestedPlayerPlanTier: "ALL_AMERICAN", playerBillingStatus: "Pending" });
  expect(data).not.toHaveProperty("playerPlanTier");
  expect(data).not.toHaveProperty("hasActivePlayerBilling");
});

it("retires ACH submissions without calling a payment provider",async()=>{expect((await ach()).status).toBe(410);expect(mocks.debit).not.toHaveBeenCalled();});
