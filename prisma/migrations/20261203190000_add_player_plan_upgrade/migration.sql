CREATE TABLE "PlayerPlanUpgrade" (
    "id" TEXT NOT NULL,
    "playerProfileId" TEXT NOT NULL,
    "requesterUserId" TEXT NOT NULL,
    "fromPlan" "Plan" NOT NULL,
    "toPlan" "Plan" NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'AWAITING_APPROVAL',
    "approverUserId" TEXT,
    "amountCents" INTEGER,
    "cardFeeCents" INTEGER,
    "processorTransactionId" TEXT,
    "paymentReference" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlayerPlanUpgrade_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PlayerPlanUpgrade_playerProfileId_status_idx" ON "PlayerPlanUpgrade"("playerProfileId", "status");
CREATE UNIQUE INDEX "PlayerPlanUpgrade_paymentReference_key" ON "PlayerPlanUpgrade"("paymentReference");
CREATE UNIQUE INDEX "PlayerPlanUpgrade_single_processing_idx" ON "PlayerPlanUpgrade"("playerProfileId") WHERE "status" = 'PROCESSING';
ALTER TABLE "PlayerPlanUpgrade" ADD CONSTRAINT "PlayerPlanUpgrade_playerProfileId_fkey" FOREIGN KEY ("playerProfileId") REFERENCES "PlayerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
