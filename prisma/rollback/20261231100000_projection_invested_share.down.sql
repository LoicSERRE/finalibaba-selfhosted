-- Reverts 20261231100000_projection_invested_share. Run as one transaction:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261231100000_projection_invested_share.down.sql
-- Loses only what the migration added: the chosen share of savings invested,
-- the projection going back to today's split.
ALTER TABLE "UserSettings" DROP COLUMN IF EXISTS "projectionInvestedShare";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261231100000_projection_invested_share';
