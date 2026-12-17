-- CreateEnum
CREATE TYPE "FlowKind" AS ENUM ('EXTERNAL_DEPOSIT', 'EXTERNAL_WITHDRAWAL', 'INTERNAL_TRANSFER', 'BUY', 'SELL', 'DIVIDEND', 'FEE', 'TAX');

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "flowKindOverride" "FlowKind";

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "portfolioCostBeforeCents" BIGINT,
ADD COLUMN     "portfolioValueBeforeCents" BIGINT;
