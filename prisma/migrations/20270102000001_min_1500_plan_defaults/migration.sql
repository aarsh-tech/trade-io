-- Retire FREE / ₹499 PAPER defaults for newly registered accounts:
-- new accounts start unsubscribed (EXPIRED) until activated on a >= ₹1,500/mo plan.
ALTER TABLE "users" ALTER COLUMN "subscriptionPlan" SET DEFAULT 'SINGLE_STRATEGY';
ALTER TABLE "users" ALTER COLUMN "subscriptionStatus" SET DEFAULT 'EXPIRED';
