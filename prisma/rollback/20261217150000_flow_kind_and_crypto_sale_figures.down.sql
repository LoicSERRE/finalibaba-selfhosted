-- Reverts 20261217150000_flow_kind_and_crypto_sale_figures. Run as one transaction:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261217150000_flow_kind_and_crypto_sale_figures.down.sql
--
-- The kinds the user confirmed are kept in "_rollback_flow_kind_override" so
-- re-applying the migration can restore them:
--   UPDATE "Transaction" t SET "flowKindOverride" = r.kind::"FlowKind"
--     FROM "_rollback_flow_kind_override" r WHERE r.id = t.id;
--   DROP TABLE "_rollback_flow_kind_override";
-- Sales the reclassification script created are ordinary "Sale" rows and stay
-- (scripts/reclassify-flows.ts --revert removes them, before this file runs).
CREATE TABLE IF NOT EXISTS "_rollback_flow_kind_override" (id TEXT PRIMARY KEY, kind TEXT NOT NULL);
INSERT INTO "_rollback_flow_kind_override" (id, kind)
  SELECT id, "flowKindOverride"::text FROM "Transaction" WHERE "flowKindOverride" IS NOT NULL
  ON CONFLICT (id) DO UPDATE SET kind = EXCLUDED.kind;

ALTER TABLE "Transaction" DROP COLUMN IF EXISTS "flowKindOverride";
-- Lost: the crypto portfolio figures captured at each sale since; the sales
-- stay and fall back to their own cost basis, as before v2.24.
ALTER TABLE "Sale" DROP COLUMN IF EXISTS "portfolioValueBeforeCents", DROP COLUMN IF EXISTS "portfolioCostBeforeCents";
DROP TYPE IF EXISTS "FlowKind";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261217150000_flow_kind_and_crypto_sale_figures';
