-- Keep BrokerType aligned with schema.prisma when FYERS enum exists
ALTER TYPE "BrokerType" ADD VALUE IF NOT EXISTS 'FYERS';
