-- CreateEnum
CREATE TYPE "MarketIndex" AS ENUM ('MSCI_WORLD', 'SP500', 'CAC40');

-- CreateEnum
CREATE TYPE "ReminderSource" AS ENUM ('FIXED_DATE', 'PEA_FIFTH_ANNIVERSARY');

-- CreateEnum
CREATE TYPE "DcaPeriod" AS ENUM ('MONTH', 'QUARTER', 'YEAR');

-- CreateEnum
CREATE TYPE "ExternalIndicator" AS ENUM ('BTC_MVRV_ZSCORE');

-- CreateEnum
CREATE TYPE "ShareState" AS ENUM ('BELOW', 'WITHIN', 'ABOVE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AlertRuleKind" ADD VALUE 'DRAWDOWN_FROM_PEAK';
ALTER TYPE "AlertRuleKind" ADD VALUE 'CATEGORY_SHARE';
ALTER TYPE "AlertRuleKind" ADD VALUE 'AGGREGATE_BALANCE';
ALTER TYPE "AlertRuleKind" ADD VALUE 'SCHEDULED_REMINDER';
ALTER TYPE "AlertRuleKind" ADD VALUE 'DCA_EXECUTION_COUNT';
ALTER TYPE "AlertRuleKind" ADD VALUE 'EXTERNAL_INDICATOR';

-- AlterTable
ALTER TABLE "AlertRule" ADD COLUMN     "dcaPeriod" "DcaPeriod",
ADD COLUMN     "indicator" "ExternalIndicator",
ADD COLUMN     "lastCheckedPeriod" TEXT,
ADD COLUMN     "lastFiredOn" TIMESTAMP(3),
ADD COLUMN     "lastLevelIndex" INTEGER,
ADD COLUMN     "lastShareState" "ShareState",
ADD COLUMN     "leadDays" INTEGER,
ADD COLUMN     "levelsPct" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[],
ADD COLUMN     "marketIndex" "MarketIndex",
ADD COLUMN     "maxPct" DOUBLE PRECISION,
ADD COLUMN     "minCount" INTEGER,
ADD COLUMN     "minPct" DOUBLE PRECISION,
ADD COLUMN     "reminderDay" INTEGER,
ADD COLUMN     "reminderMonth" INTEGER,
ADD COLUMN     "reminderSource" "ReminderSource",
ADD COLUMN     "shareCategory" TEXT;

-- CreateTable
CREATE TABLE "_AlertRuleAccounts" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_AlertRuleAccounts_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateTable
CREATE TABLE "_AlertRuleBasket" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_AlertRuleBasket_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "_AlertRuleAccounts_B_index" ON "_AlertRuleAccounts"("B");

-- CreateIndex
CREATE INDEX "_AlertRuleBasket_B_index" ON "_AlertRuleBasket"("B");

-- AddForeignKey
ALTER TABLE "_AlertRuleAccounts" ADD CONSTRAINT "_AlertRuleAccounts_A_fkey" FOREIGN KEY ("A") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AlertRuleAccounts" ADD CONSTRAINT "_AlertRuleAccounts_B_fkey" FOREIGN KEY ("B") REFERENCES "AlertRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AlertRuleBasket" ADD CONSTRAINT "_AlertRuleBasket_A_fkey" FOREIGN KEY ("A") REFERENCES "AlertRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AlertRuleBasket" ADD CONSTRAINT "_AlertRuleBasket_B_fkey" FOREIGN KEY ("B") REFERENCES "Holding"("id") ON DELETE CASCADE ON UPDATE CASCADE;
