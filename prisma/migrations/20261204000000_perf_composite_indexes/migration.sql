-- Performance indexes for strategy execution lookups, daily risk P&L, protective SL checks, and charges backfill.

CREATE INDEX IF NOT EXISTS "strategy_executions_strategyId_startedAt_idx" ON "strategy_executions"("strategyId", "startedAt");
CREATE INDEX IF NOT EXISTS "orders_userId_isPaperTrade_status_createdAt_idx" ON "orders"("userId", "isPaperTrade", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "orders_brokerAccountId_status_createdAt_idx" ON "orders"("brokerAccountId", "status", "createdAt");
