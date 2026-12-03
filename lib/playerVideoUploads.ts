import type { Prisma } from "@prisma/client";
import { effectivePlayerPlan, limits } from "@/app/lib/visibility";
import { prisma } from "@/lib/prisma";

type Video = { id?: string; publicUrl?: string; [key: string]: unknown };
type ProfileData = { localVideos?: Video[]; videoSocial?: { localVideos?: Video[] }; [key: string]: unknown };

export function savedPlayerVideos(data: unknown): Video[] {
  const stored = (data ?? {}) as ProfileData;
  return Array.isArray(stored.localVideos) ? stored.localVideos
    : Array.isArray(stored.videoSocial?.localVideos) ? stored.videoSocial.localVideos : [];
}

export function canReserveVideo(max: number, savedCount: number, reservedCount: number) {
  return savedCount + reservedCount < max;
}

export function registeredVideoEdits(input: unknown, data: unknown): Video[] {
  if (!Array.isArray(input)) return savedPlayerVideos(data);
  const saved = new Map(savedPlayerVideos(data).map((video) => [video.id, video]));
  return input.flatMap((edit) => {
    const original = saved.get(edit?.id);
    if (!original) return [];
    saved.delete(edit.id);
    const category = ["Hitting", "Fielding", "Pitching", "Baserunning"].includes(edit.category) ? edit.category : original.category;
    return [{ ...original, title: typeof edit.title === "string" ? edit.title.trim() : original.title, category }];
  });
}

export async function lockPlayerVideoProfile(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "PlayerProfile" WHERE id = ${id} FOR UPDATE`;
  return tx.playerProfile.findUnique({ where: { id }, select: { id: true, email: true, data: true, playerPlanTier: true, hasActiveTeamBilling: true } });
}

export async function reservePlayerVideoSlot(profileId: string, actorUserId: string, draftId: string) {
  return prisma.$transaction(async (tx) => {
    const profile = await lockPlayerVideoProfile(tx, profileId);
    if (!profile) throw new Error("Player profile not found.");
    const now = new Date();
    await tx.playerVideoUploadSlot.deleteMany({ where: { playerProfileId: profileId, expiresAt: { lte: now } } });
    const existing = await tx.playerVideoUploadSlot.findUnique({ where: { playerProfileId_draftId: { playerProfileId: profileId, draftId } } });
    if (existing) {
      if (existing.actorUserId !== actorUserId) throw new Error("This upload is already in progress.");
      return existing;
    }
    const reservedCount = await tx.playerVideoUploadSlot.count({ where: { playerProfileId: profileId } });
    if (!canReserveVideo(limits(effectivePlayerPlan(profile)).videoUploadsMax, savedPlayerVideos(profile.data).length, reservedCount)) {
      throw new Error("Your plan has reached its video upload limit.");
    }
    return tx.playerVideoUploadSlot.create({ data: { playerProfileId: profileId, actorUserId, draftId, expiresAt: new Date(now.getTime() + 3_600_000) } });
  });
}

export async function completePlayerVideoSlot(profileId: string, slotId: string, video: Video) {
  return prisma.$transaction(async (tx) => {
    const profile = await lockPlayerVideoProfile(tx, profileId);
    if (!profile) return null;
    const slot = await tx.playerVideoUploadSlot.findFirst({ where: { id: slotId, playerProfileId: profileId, draftId: video.id } });
    if (!slot) return null;
    const existingVideos = savedPlayerVideos(profile.data);
    await tx.playerVideoUploadSlot.delete({ where: { id: slot.id } });
    if (existingVideos.some((saved) => saved.id === video.id || saved.publicUrl === video.publicUrl)) return null;
    if (!canReserveVideo(limits(effectivePlayerPlan(profile)).videoUploadsMax, existingVideos.length, 0)) return null;
    await tx.playerProfile.update({ where: { id: profileId }, data: { data: { ...(profile.data as object), localVideos: [video, ...existingVideos] } as Prisma.InputJsonValue } });
    return profile.email;
  });
}
