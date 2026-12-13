-- Always-Hedged Stock Iron Condor (STOCK_IRON_CONDOR): positional NRML F&O condor with Quick Book & Rotate and NSE event guard.
-- On its own migration because Postgres cannot use a new enum value in the transaction that adds it.
ALTER TYPE "StrategyType" ADD VALUE IF NOT EXISTS 'STOCK_IRON_CONDOR' AFTER 'STOCKS_IN_PLAY';
