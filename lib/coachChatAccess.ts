import type { Prisma } from "@prisma/client";

export const coachChatEligiblePlayer: Prisma.UserWhereInput = {
  OR: [
    { PlayerProfile: { is: { hasActiveTeamBilling: true } } },
    { PlayerProfile: { is: { playerPlanTier: { in: ["ALL_AMERICAN", "TEAM"] } } } },
    { PlayerProfile: { is: null }, Player: { is: { plan: { in: ["ALL_AMERICAN", "TEAM"] } } } },
  ],
};

export const coachChatEligibleConversation: Prisma.ChatConversationWhereInput = {
  participants: { none: { role: "PLAYER", user: { NOT: coachChatEligiblePlayer } } },
};
