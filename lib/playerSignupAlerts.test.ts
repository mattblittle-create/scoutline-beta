import { beforeEach, describe, expect, it, vi } from "vitest";
import { deliverPlayerSignupAlert } from "./playerSignupAlerts";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  updateMany: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { playerProfile: { findFirst: mocks.findFirst, updateMany: mocks.updateMany } },
}));
vi.mock("resend", () => ({
  Resend: class { emails = { send: mocks.send }; },
}));

const now = new Date("2026-12-07T18:00:00Z");
const player = {
  id: "signup-1",
  createdAt: new Date("2026-12-07T15:00:00Z"),
  signupAlertPlan: "REDSHIRT",
  requestedPlayerPlanTier: null,
  hasActivePlayerBilling: false,
  data: {
    firstName: "Alex", lastName: "Sample", gradYear: 2028, primaryPos: "SS",
    hometown: "Raleigh", state: "NC", phone: "555-0100",
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("RESEND_API_KEY", "test");
  mocks.send.mockResolvedValue({ error: null });
});

describe("player signup alerts", () => {
  it("sends the requested details once and leaves other profile data out", async () => {
    mocks.findFirst.mockResolvedValueOnce(player).mockResolvedValueOnce(null);
    await deliverPlayerSignupAlert({ id: player.id }, now);
    await deliverPlayerSignupAlert({ id: player.id }, now);
    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ signupAlertSentAt: null, id: player.id }),
    }));
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      to: "myscoutline@gmail.com",
      text: "Great news! Alex Sample, a Class of 2028 shortstop from Raleigh, NC, just set up their Redshirt plan.",
    }), { idempotencyKey: "scoutline-player-signup-signup-1" });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: player.id, signupAlertSentAt: null }, data: { signupAlertSentAt: now },
    });
  });

  it("waits for profile details, then reports missing details and pending checkout", async () => {
    mocks.findFirst.mockResolvedValue({
      ...player,
      signupAlertPlan: "WALK_ON",
      requestedPlayerPlanTier: "WALK_ON",
      data: { firstName: "Alex", lastName: "Sample" },
    });
    await deliverPlayerSignupAlert({ id: player.id }, now);
    expect(mocks.send).not.toHaveBeenCalled();
    await deliverPlayerSignupAlert({ id: player.id }, new Date("2026-12-08T18:00:00Z"));
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining("selected Walk-On (checkout pending)"),
    }), expect.anything());
  });

  it("retains the pending alert if the provider rejects delivery", async () => {
    mocks.findFirst.mockResolvedValue(player);
    mocks.send.mockResolvedValue({ error: { message: "Unavailable" } });
    await expect(deliverPlayerSignupAlert({ id: player.id }, now)).rejects.toThrow("could not be sent");
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });
});
