// app/api/upload/video/client/route.ts

import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth/getCurrentUser";
import { playerProfileEditors } from "@/lib/playerProfileAccess";
import { completePlayerVideoSlot, lockPlayerVideoProfile, reservePlayerVideoSlot, savedPlayerVideos } from "@/lib/playerVideoUploads";
import type { Prisma } from "@prisma/client";
import { start } from "workflow/api";
import { processVideoWorkflow } from "@/workflows/process-video";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_VIDEO_TYPES = [
  "video/mp4",
  "video/quicktime",
];

function safeSlug(v: string) {
  return (v || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "player";
}

export async function POST(request: Request): Promise<Response> {
  try {
    const body = (await request.json()) as HandleUploadBody;

    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        let parsed: {
          email?: string;
          userSlug?: string;
          draftId?: string;
          title?: string;
          fileType?: string;
          fileSize?: number;
          originalName?: string;
          category?: string;
        } = {};

        try {
          parsed = clientPayload ? JSON.parse(clientPayload) : {};
        } catch {
          parsed = {};
        }

        const email = (parsed.email || "").trim().toLowerCase();
        const user = await getCurrentUser();
        if (!user || !email || !parsed.draftId?.trim()) throw new Error("Sign in to upload videos to an editable player profile.");
        const profile = await prisma.playerProfile.findFirst({
          where: { email, ...playerProfileEditors(user) },
          select: { id: true, user: { select: { slug: true } } },
        });
        if (!profile) throw new Error("You cannot upload videos to this player profile.");
        const reservation = await reservePlayerVideoSlot(profile.id, user.id, parsed.draftId.trim());

        const userSlug = safeSlug(profile.user?.slug || profile.id);
        const originalName =
          String(parsed.originalName || pathname || "video")
            .replace(/[^a-zA-Z0-9._-]+/g, "-")
            .replace(/-+/g, "-")
            .replace(/^-+|-+$/g, "") || "video";

return {
  allowedContentTypes: ALLOWED_VIDEO_TYPES,
  maximumSizeInBytes: 500 * 1024 * 1024,
  addRandomSuffix: true,
  validUntil: reservation.expiresAt.getTime(),
          tokenPayload: JSON.stringify({
            profileId: profile.id,
            slotId: reservation.id,
            userSlug,
            draftId: reservation.draftId,
            title: parsed.title || "",
            fileType: parsed.fileType || "",
            fileSize: Number.isFinite(Number(parsed.fileSize)) ? Number(parsed.fileSize) : 0,
            originalName: parsed.originalName || "",
            category: parsed.category || "",
          }),
          pathname: `videos/${userSlug}/${originalName}`,
        };
      },

      onUploadCompleted: async ({ blob, tokenPayload }) => {
        try {
          const parsed =
            typeof tokenPayload === "string" && tokenPayload
              ? JSON.parse(tokenPayload)
              : {};

          const profileId = String(parsed?.profileId || "");
          const slotId = String(parsed?.slotId || "");
          if (!profileId || !slotId) return;

          const newVideo = {
            id:
              typeof parsed?.draftId === "string" && parsed.draftId.trim()
                ? parsed.draftId.trim()
                : crypto.randomUUID(),
            title:
              typeof parsed?.title === "string" && parsed.title.trim()
                ? parsed.title.trim()
                : typeof parsed?.originalName === "string" && parsed.originalName.trim()
                ? parsed.originalName.replace(/\.[^.]+$/, "").trim()
                : "video",
            publicUrl: String(blob.url || "").trim(),
            originalPublicUrl: String(blob.url || "").trim(),

            processingStatus: "processing",
            optimized: false,
            processingError: null,

            fileType:
              typeof parsed?.fileType === "string" && parsed.fileType.trim()
                ? parsed.fileType.trim()
                : String(blob.contentType || "video/mp4"),
            fileSize: Number.isFinite(Number(parsed?.fileSize))
              ? Number(parsed.fileSize)
              : 0,
            addedAt: Date.now(),
            category:
              parsed?.category === "Hitting" ||
              parsed?.category === "Fielding" ||
              parsed?.category === "Pitching" ||
              parsed?.category === "Baserunning"
                ? parsed.category
                : null,
          };

          const email = await completePlayerVideoSlot(profileId, slotId, newVideo);
          if (!email) return;

          const user = await prisma.user.findFirst({
            where: { email: { equals: email, mode: "insensitive" } },
            select: { slug: true },
          });

          if (user?.slug) {
            await prisma.publicProfileCache
              .delete({ where: { slug: user.slug } })
              .catch(() => {});
          }

          try {
  const run = await start(processVideoWorkflow, [
    {
      email,
      videoId: newVideo.id,
      sourceUrl: newVideo.publicUrl,
      originalName:
        typeof parsed?.originalName === "string"
          ? parsed.originalName
          : "",
      title: newVideo.title,
      category: newVideo.category,
    },
  ]);

  console.log(
    `[video upload] optimization workflow started: ${run.runId} (${newVideo.id})`
  );
} catch (workflowError) {
  console.error(
    "[video upload] failed to start optimization workflow:",
    workflowError
  );

  await prisma.$transaction(async (tx) => {
    const profile = await lockPlayerVideoProfile(tx, profileId);
    if (!profile) return;
    const failedLocalVideos = savedPlayerVideos(profile.data).map((video) => {
    if (String(video?.id || "").trim() !== newVideo.id) {
      return video;
    }

    return {
      ...video,
      processingStatus: "error",
      optimized: false,
      processingError:
        "ScoutLine could not start video optimization. Please remove the video and try uploading it again.",
    };
  });

    await tx.playerProfile.update({ where: { id: profileId }, data: { data: {
      ...(profile.data as object), localVideos: failedLocalVideos,
    } as Prisma.InputJsonValue } });
  });
}

        } catch (err) {
          console.error("[video upload] onUploadCompleted DB update failed:", err);
          throw err;
        }
      },
    });

    return NextResponse.json(jsonResponse);
  } catch (error: any) {
    console.error("Client video upload route error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to handle upload" },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false }, { status: 401 });
  const body = await request.json().catch(() => null);
  const draftId = typeof body?.draftId === "string" ? body.draftId.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!draftId || !email) return NextResponse.json({ ok: false }, { status: 400 });
  const profile = await prisma.playerProfile.findFirst({ where: { email, ...playerProfileEditors(user) }, select: { id: true } });
  if (!profile) return NextResponse.json({ ok: false }, { status: 403 });
  await prisma.$transaction(async (tx) => {
    await lockPlayerVideoProfile(tx, profile.id);
    await tx.playerVideoUploadSlot.deleteMany({ where: { playerProfileId: profile.id, actorUserId: user.id, draftId } });
  });
  return NextResponse.json({ ok: true });
}
