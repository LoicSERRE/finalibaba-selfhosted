-- Reverts 20261217234209_pea_kept_past_five_years. Run as one transaction:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261217234209_pea_kept_past_five_years.down.sql
--
-- Lost: which PEAs were marked kept past 5 years. The rate already stored on
-- each account (taxRatePct) stays as it is.
ALTER TABLE "Account" DROP COLUMN IF EXISTS "peaKeptPastFiveYears";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261217234209_pea_kept_past_five_years';
