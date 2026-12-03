ALTER TABLE "PlayerProfile" ADD COLUMN "requestedPlayerPlanTier" "Plan";
ALTER TABLE "PlayerInvoice" ADD COLUMN "requestedPlanTier" "Plan";
ALTER TYPE "TokenPurpose" ADD VALUE 'PARENT_SETUP';
ALTER TABLE "VerificationToken" ADD COLUMN "parentPlayerEmail" TEXT;

UPDATE "PlayerInvoice" AS invoice
SET "requestedPlanTier" = profile."playerPlanTier"
FROM "PlayerProfile" AS profile
WHERE invoice."playerProfileId" = profile.id
  AND invoice.status IN ('OPEN', 'PAST_DUE')
  AND profile."playerBillingStatus" = 'Pending'
  AND NOT profile."hasActivePlayerBilling"
  AND NOT profile."hasActiveTeamBilling"
  AND profile."playerPlanTier" IN ('WALK_ON', 'ALL_AMERICAN');

WITH pending AS (
  UPDATE "PlayerProfile"
  SET "requestedPlayerPlanTier" = "playerPlanTier", "playerPlanTier" = 'REDSHIRT'
  WHERE "playerBillingStatus" = 'Pending'
    AND NOT "hasActivePlayerBilling" AND NOT "hasActiveTeamBilling"
    AND "playerPlanTier" IN ('WALK_ON', 'ALL_AMERICAN')
  RETURNING "userId"
)
UPDATE "Player" SET plan = 'REDSHIRT' WHERE "userId" IN (SELECT "userId" FROM pending);
