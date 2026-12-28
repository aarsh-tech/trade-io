-- Create SubscriptionPlan & SubscriptionStatus enums and User entitlement columns idempotently.
DO $$ BEGIN
  CREATE TYPE "SubscriptionPlan" AS ENUM ('FREE', 'PAPER', 'SINGLE_STRATEGY', 'PRO', 'ELITE', 'UNLIMITED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'TRIAL', 'EXPIRED', 'CANCELLED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "subscriptionPlan" "SubscriptionPlan" NOT NULL DEFAULT 'PAPER';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "subscriptionStatus" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "subscriptionStartsAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "subscriptionExpiresAt" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "maxLiveStrategies" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "allowedStrategies" "StrategyType"[] NOT NULL DEFAULT ARRAY[]::"StrategyType"[];
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "allowLiveTrading" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "allowScanners" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "subscriptionNotes" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "riskAcceptedAt" TIMESTAMP(3);
