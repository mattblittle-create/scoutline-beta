ALTER TABLE "PlayerProfile"
ADD COLUMN "signupAlertPlan" "Plan",
ADD COLUMN "signupAlertSentAt" TIMESTAMP(3);

CREATE INDEX "PlayerProfile_signupAlertSentAt_signupAlertPlan_createdAt_idx"
ON "PlayerProfile"("signupAlertSentAt", "signupAlertPlan", "createdAt");
