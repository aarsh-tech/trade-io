-- Add BillingCycle and StaticIpMode enums + per-user and per-broker Static IP / Proxy fields.
DO $$ BEGIN
  CREATE TYPE "BillingCycle" AS ENUM ('MONTHLY', 'QUARTERLY', 'ANNUAL');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "StaticIpMode" AS ENUM ('NONE', 'DEDICATED_MANAGED', 'BYO_PROXY', 'SERVER_DIRECT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "billingCycle" "BillingCycle" NOT NULL DEFAULT 'MONTHLY';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "staticIpMode" "StaticIpMode" NOT NULL DEFAULT 'NONE';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "assignedStaticIp" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "proxyUrlEnc" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "staticIpLabel" TEXT;

ALTER TABLE "broker_accounts" ADD COLUMN IF NOT EXISTS "staticIpMode" "StaticIpMode" NOT NULL DEFAULT 'NONE';
ALTER TABLE "broker_accounts" ADD COLUMN IF NOT EXISTS "assignedStaticIp" TEXT;
ALTER TABLE "broker_accounts" ADD COLUMN IF NOT EXISTS "proxyUrlEnc" TEXT;
ALTER TABLE "broker_accounts" ADD COLUMN IF NOT EXISTS "staticIpLabel" TEXT;

-- Preserve seamless server-direct routing for Owner / Admin accounts.
UPDATE "users"
SET "staticIpMode" = 'SERVER_DIRECT'
WHERE "role" = 'ADMIN'
   OR "subscriptionPlan" = 'UNLIMITED'
   OR LOWER("email") = 'aarsh@tradeio.site'
   OR LOWER("email") LIKE 'aarsh.%';

UPDATE "broker_accounts" ba
SET "staticIpMode" = 'SERVER_DIRECT'
FROM "users" u
WHERE ba."userId" = u."id"
  AND u."staticIpMode" = 'SERVER_DIRECT';
