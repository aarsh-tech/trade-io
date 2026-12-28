-- Add allowAllStrategies, allowedPages, RefreshToken device metadata, and AuditLog table.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "allowAllStrategies" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "allowedPages" TEXT[] NOT NULL DEFAULT ARRAY['DASHBOARD','STRATEGIES','PAPER_TRADES','SCANNERS']::TEXT[];

ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "ipAddress" TEXT;
ALTER TABLE "refresh_tokens" ADD COLUMN IF NOT EXISTS "userAgent" TEXT;

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "actorId" TEXT,
  "action" TEXT NOT NULL,
  "target" TEXT,
  "details" TEXT,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "audit_logs_userId_createdAt_idx" ON "audit_logs"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "audit_logs_createdAt_idx" ON "audit_logs"("createdAt");

-- Ensure owner and admins keep allowAllStrategies = true and full pages.
UPDATE "users"
SET
  "allowAllStrategies" = true,
  "allowedPages" = ARRAY['DASHBOARD','STRATEGIES','PAPER_TRADES','BROKERS','SCANNERS']::TEXT[]
WHERE "role" = 'ADMIN'
   OR "subscriptionPlan" = 'UNLIMITED'
   OR LOWER("email") = 'aarsh@tradeio.site'
   OR LOWER("email") LIKE 'aarsh%';
