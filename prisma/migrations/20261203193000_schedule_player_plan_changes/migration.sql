ALTER TABLE "PlayerPlanUpgrade" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'UPGRADE';
ALTER TABLE "PlayerPlanUpgrade" ADD COLUMN "effectiveAt" TIMESTAMP(3);
CREATE INDEX "PlayerPlanUpgrade_status_effectiveAt_idx" ON "PlayerPlanUpgrade"("status", "effectiveAt");
CREATE UNIQUE INDEX "PlayerPlanUpgrade_single_scheduled_idx" ON "PlayerPlanUpgrade"("playerProfileId") WHERE "status" = 'SCHEDULED';
