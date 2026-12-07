import { Resend } from "resend";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { planTierLabelFromDb } from "@/lib/billing/plans";

const recipient = "myscoutline@gmail.com";
const detailWaitMs = 24 * 60 * 60 * 1000;
const positions: Readonly<Record<string, string>> = {
  P: "pitcher", C: "catcher", "1B": "first baseman", "2B": "second baseman",
  SS: "shortstop", "3B": "third baseman", LF: "left fielder", CF: "center fielder",
  RF: "right fielder", Utility: "utility player", CIF: "corner infielder",
  MIF: "middle infielder", OF: "outfielder",
};

const pending = {
  signupAlertPlan: { in: ["REDSHIRT", "WALK_ON", "ALL_AMERICAN"] },
  signupAlertSentAt: null,
  user: { is: { passwordHash: { not: null } } },
} satisfies Prisma.PlayerProfileWhereInput;

export async function deliverPlayerSignupAlert(where: { id: string } | { userId: string }, now = new Date()) {
  const profile = await prisma.playerProfile.findFirst({
    where: { ...pending, ...where },
    select: {
      id: true, data: true, createdAt: true, signupAlertPlan: true,
      requestedPlayerPlanTier: true, hasActivePlayerBilling: true,
    },
  });
  if (!profile?.signupAlertPlan) return;

  const data = profile.data && typeof profile.data === "object" && !Array.isArray(profile.data)
    ? profile.data : {};
  const firstName = typeof data.firstName === "string" ? data.firstName.trim() : "";
  const lastName = typeof data.lastName === "string" ? data.lastName.trim() : "";
  const city = typeof data.hometown === "string" ? data.hometown.trim() : "";
  const state = typeof data.state === "string" ? data.state.trim() : "";
  const year = typeof data.gradYear === "number" && Number.isInteger(data.gradYear) ? data.gradYear : null;
  const position = typeof data.primaryPos === "string" && Object.prototype.hasOwnProperty.call(positions, data.primaryPos)
    ? positions[data.primaryPos] : "";
  if (!firstName || !lastName) return;
  if ((!city || !state || !year || !position) && now.getTime() - profile.createdAt.getTime() < detailWaitMs) return;

  const plan = planTierLabelFromDb(profile.signupAlertPlan);
  const complete = Boolean(city && state && year && position);
  const checkoutPending = profile.signupAlertPlan !== "REDSHIRT"
    && (profile.requestedPlayerPlanTier === profile.signupAlertPlan || !profile.hasActivePlayerBilling);
  const action = checkoutPending ? `selected ${plan} (checkout pending)` : `set up their ${plan} plan`;
  const text = complete
    ? `Great news! ${firstName} ${lastName}, a Class of ${year} ${position} from ${city}, ${state}, just ${action}.`
    : `Great news! ${firstName} ${lastName} just ${action}.\n\nGraduation year: ${year ?? "Not provided"}\nPrimary position: ${position || "Not provided"}\nHometown: ${[city, state].filter(Boolean).join(", ") || "Not provided"}`;

  if (!process.env.RESEND_API_KEY) throw new Error("Signup alert email service is unavailable.");
  const result = await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: process.env.EMAIL_FROM || "ScoutLine <onboarding@myscoutline.com>",
    to: recipient,
    subject: "ScoutLine has a new player signup",
    text,
  }, { idempotencyKey: `scoutline-player-signup-${profile.id}` });
  if (result.error) throw new Error("Signup alert email could not be sent.");
  await prisma.playerProfile.updateMany({
    where: { id: profile.id, signupAlertSentAt: null },
    data: { signupAlertSentAt: now },
  });
}

export async function deliverOverduePlayerSignupAlerts(now = new Date()) {
  const profiles = await prisma.playerProfile.findMany({
    where: {
      ...pending,
      createdAt: { lte: new Date(now.getTime() - detailWaitMs) },
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 25,
  });
  const results = await Promise.allSettled(profiles.map(({ id }) => deliverPlayerSignupAlert({ id }, now)));
  return { processed: profiles.length, failed: results.filter((result) => result.status === "rejected").length };
}
