-- Reverts 20261217140000_employee_savings_depreciation_goal_basis. Run as one transaction:
--   psql "$DATABASE_URL" -1 -f prisma/rollback/20261217140000_employee_savings_depreciation_goal_basis.down.sql
--
-- Postgres cannot drop a value from an enum, so "AccountType" is rebuilt
-- without EMPLOYEE_SAVINGS. No account is lost: an employee savings account
-- goes back to CHECKING (what the sync gave it before), and its id is kept in
-- "_rollback_employee_savings" so re-applying the migration can restore it:
--   UPDATE "Account" SET type = 'EMPLOYEE_SAVINGS' WHERE id IN (SELECT id FROM "_rollback_employee_savings");
--   DROP TABLE "_rollback_employee_savings";
-- Otherwise lost: a car's yearly depreciation and the date of its value, and
-- a goal's "financial" basis (the goal stays, on net worth).
CREATE TABLE IF NOT EXISTS "_rollback_employee_savings" (id TEXT PRIMARY KEY);
INSERT INTO "_rollback_employee_savings" (id)
  SELECT id FROM "Account" WHERE type::text = 'EMPLOYEE_SAVINGS' ON CONFLICT DO NOTHING;
UPDATE "Account" SET type = 'CHECKING' WHERE type::text = 'EMPLOYEE_SAVINGS';

ALTER TYPE "AccountType" RENAME TO "AccountType_v224";
CREATE TYPE "AccountType" AS ENUM ('CHECKING', 'SAVINGS', 'INVESTMENT', 'REAL_ESTATE', 'MEAL_VOUCHER', 'CRYPTO', 'AUTOMOBILE', 'LOAN');
ALTER TABLE "Account" ALTER COLUMN "type" TYPE "AccountType" USING "type"::text::"AccountType";
DROP TYPE "AccountType_v224";

ALTER TABLE "Account"
  DROP COLUMN IF EXISTS "manualValueDate",
  DROP COLUMN IF EXISTS "annualDepreciationPct";
ALTER TABLE "Goal" DROP COLUMN IF EXISTS "basis";
DROP TYPE IF EXISTS "GoalBasis";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261217140000_employee_savings_depreciation_goal_basis';
