-- Reverts 20261218134111_alert_rule_portfolio_kinds. Run as one transaction:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261218134111_alert_rule_portfolio_kinds.down.sql
--
-- Lost: every rule of the six v2.26 kinds (deleted, they cannot exist without
-- their columns) and the accounts/holdings picked for them. Rules of the
-- earlier kinds are untouched.
DELETE FROM "AlertRule" WHERE kind::text IN (
  'DRAWDOWN_FROM_PEAK', 'CATEGORY_SHARE', 'AGGREGATE_BALANCE',
  'SCHEDULED_REMINDER', 'DCA_EXECUTION_COUNT', 'EXTERNAL_INDICATOR'
);
DROP TABLE IF EXISTS "_AlertRuleAccounts";
DROP TABLE IF EXISTS "_AlertRuleBasket";
ALTER TABLE "AlertRule"
  DROP COLUMN IF EXISTS "dcaPeriod", DROP COLUMN IF EXISTS "indicator",
  DROP COLUMN IF EXISTS "lastCheckedPeriod", DROP COLUMN IF EXISTS "lastFiredOn",
  DROP COLUMN IF EXISTS "lastLevelIndex", DROP COLUMN IF EXISTS "lastShareState",
  DROP COLUMN IF EXISTS "leadDays", DROP COLUMN IF EXISTS "levelsPct",
  DROP COLUMN IF EXISTS "marketIndex", DROP COLUMN IF EXISTS "maxPct",
  DROP COLUMN IF EXISTS "minCount", DROP COLUMN IF EXISTS "minPct",
  DROP COLUMN IF EXISTS "reminderDay", DROP COLUMN IF EXISTS "reminderMonth",
  DROP COLUMN IF EXISTS "reminderSource", DROP COLUMN IF EXISTS "shareCategory";
-- PostgreSQL cannot drop an enum value: the type is rebuilt without them.
ALTER TYPE "AlertRuleKind" RENAME TO "AlertRuleKind_v226";
CREATE TYPE "AlertRuleKind" AS ENUM (
  'ACCOUNT_BALANCE', 'BUDGET_OVERRUN', 'ACCOUNT_OVERDRAFT', 'INVESTMENT_VALUE',
  'HOLDING_PRICE', 'UNREALIZED_GAIN', 'REBALANCING_DRIFT', 'NEW_TRANSACTION'
);
ALTER TABLE "AlertRule" ALTER COLUMN "kind" TYPE "AlertRuleKind" USING kind::text::"AlertRuleKind";
DROP TYPE "AlertRuleKind_v226";
DROP TYPE IF EXISTS "MarketIndex";
DROP TYPE IF EXISTS "ReminderSource";
DROP TYPE IF EXISTS "DcaPeriod";
DROP TYPE IF EXISTS "ExternalIndicator";
DROP TYPE IF EXISTS "ShareState";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261218134111_alert_rule_portfolio_kinds';
