-- Reverses migration 20261217120000_sale_sync_source. Run by hand, in one
-- transaction, then deploy the previous app version:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261217120000_sale_sync_source.down.sql
-- Nothing is lost: a sale the sync recorded stays a sale (ticker, quantity,
-- proceeds, cost basis, date), it only stops knowing it came from the sync.
ALTER TABLE "Sale" DROP CONSTRAINT "Sale_transactionId_fkey";
DROP INDEX "Sale_transactionId_key";
ALTER TABLE "Sale" DROP COLUMN "estimated",
DROP COLUMN "name",
DROP COLUMN "source",
DROP COLUMN "transactionId";
DROP TYPE "SaleSource";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261217120000_sale_sync_source';
