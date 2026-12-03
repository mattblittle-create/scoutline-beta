import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { canReserveVideo, registeredVideoEdits, savedPlayerVideos } from "@/lib/playerVideoUploads";

describe("player video slots", () => {
  it("counts in-flight uploads alongside saved uploads", () => {
    expect(canReserveVideo(3, 2, 0)).toBe(true);
    expect(canReserveVideo(3, 2, 1)).toBe(false);
    expect(canReserveVideo(0, 0, 0)).toBe(false);
    expect(canReserveVideo(Infinity, 10, 2)).toBe(true);
  });

  it("reads legacy saved uploads and treats an empty canonical list as a deletion", () => {
    const legacy = { videoSocial: { localVideos: [{ id: "original" }] } };
    expect(savedPlayerVideos(legacy)).toEqual([{ id: "original" }]);
    expect(savedPlayerVideos({ ...legacy, localVideos: [] })).toEqual([]);
  });

  it("only accepts edits to registered uploads and keeps their URLs and processing state", () => {
    const data = { localVideos: [{ id: "registered", publicUrl: "stored-url", processingStatus: "ready" }] };
    expect(registeredVideoEdits([
      { id: "registered", publicUrl: "other-url", title: "Highlight" },
      { id: "registered", title: "Duplicate" },
      { id: "new", publicUrl: "unregistered-url" },
    ], data)).toEqual([{ id: "registered", publicUrl: "stored-url", processingStatus: "ready", title: "Highlight", category: undefined }]);
  });
});
