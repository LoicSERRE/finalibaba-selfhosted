-- Reverts 20261230120000_projection_reference. Run as one transaction:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261230120000_projection_reference.down.sql
-- Loses only what the migration added: the reference return and its weight,
-- back to the values built into the projection.
ALTER TABLE "UserSettings"
  DROP COLUMN IF EXISTS "projectionReferenceRate",
  DROP COLUMN IF EXISTS "projectionReferenceYears";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261230120000_projection_reference';
