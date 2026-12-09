import type { Prisma } from "@prisma/client";

export function playerProfileEditors(user: { id: string; email: string }): Prisma.PlayerProfileWhereInput {
  return {
    OR: [
      { userId: user.id },
      { userId: null, email: { equals: user.email, mode: "insensitive" } },
      { parentLinks: { some: { parentProfile: { userId: user.id } } } },
      { teamMemberships: { some: {
        isActive: true, role: "PLAYER",
        team: { memberships: { some: { userId: user.id, isActive: true, role: "TEAM_ADMIN" } } },
      } } },
    ],
  };
}

export function editablePlayerUsers(user: { id: string; email: string }): Prisma.UserWhereInput {
  return { OR: [{ id: user.id }, { PlayerProfile: { is: playerProfileEditors(user) } }] };
}
