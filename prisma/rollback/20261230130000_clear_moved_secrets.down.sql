-- Reverts 20261230130000_clear_moved_secrets. Run as one transaction:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261230130000_clear_moved_secrets.down.sql
-- Nothing to put back: the erased copies were read by no version since v2.0,
-- and the live values are in "User" and "InstanceSettings".
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261230130000_clear_moved_secrets';
