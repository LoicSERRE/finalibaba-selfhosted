-- CreateEnum
CREATE TYPE "GoalBasis" AS ENUM ('NET_WORTH', 'FINANCIAL');

-- AlterEnum
ALTER TYPE "AccountType" ADD VALUE 'EMPLOYEE_SAVINGS';

-- AlterTable
ALTER TABLE "Account" ADD COLUMN     "annualDepreciationPct" DOUBLE PRECISION,
ADD COLUMN     "manualValueDate" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Goal" ADD COLUMN     "basis" "GoalBasis" NOT NULL DEFAULT 'NET_WORTH';
