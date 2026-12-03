CREATE TABLE "PlayerVideoUploadSlot" (
  "id" TEXT NOT NULL,
  "playerProfileId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "draftId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PlayerVideoUploadSlot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PlayerVideoUploadSlot_playerProfileId_fkey" FOREIGN KEY ("playerProfileId") REFERENCES "PlayerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PlayerVideoUploadSlot_playerProfileId_draftId_key" ON "PlayerVideoUploadSlot"("playerProfileId", "draftId");
CREATE INDEX "PlayerVideoUploadSlot_playerProfileId_expiresAt_idx" ON "PlayerVideoUploadSlot"("playerProfileId", "expiresAt");
