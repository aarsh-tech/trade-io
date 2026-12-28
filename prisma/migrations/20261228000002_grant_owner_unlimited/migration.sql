-- Ensure owner (aarsh@tradeio.site) and all ADMIN accounts have full ADMIN + UNLIMITED access
UPDATE "users"
SET
  "role" = 'ADMIN',
  "subscriptionPlan" = 'UNLIMITED',
  "subscriptionStatus" = 'ACTIVE',
  "maxLiveStrategies" = -1,
  "allowedStrategies" = ARRAY[]::"StrategyType"[],
  "allowLiveTrading" = true,
  "allowScanners" = true,
  "subscriptionExpiresAt" = NULL
WHERE "role" = 'ADMIN'
   OR LOWER("email") = 'aarsh@tradeio.site'
   OR LOWER("email") LIKE 'aarsh%';
