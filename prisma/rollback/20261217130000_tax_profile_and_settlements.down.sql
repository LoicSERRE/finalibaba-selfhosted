-- Reverts 20261217130000_tax_profile_and_settlements. Run as one transaction:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261217130000_tax_profile_and_settlements.down.sql
-- Loses only what the migration added: the tax profile (option, marginal rate,
-- social levies rate) and the record of which tax years were marked paid. The
-- suggested rates and every account's own rate are untouched.
DROP TABLE IF EXISTS "TaxYearSettlement";
ALTER TABLE "UserSettings"
  DROP COLUMN IF EXISTS "incomeTaxOption",
  DROP COLUMN IF EXISTS "marginalIncomeTaxRate",
  DROP COLUMN IF EXISTS "socialLeviesRate";
DROP TYPE IF EXISTS "IncomeTaxOption";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261217130000_tax_profile_and_settlements';
