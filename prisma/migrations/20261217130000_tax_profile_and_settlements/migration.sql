-- CreateEnum
CREATE TYPE "IncomeTaxOption" AS ENUM ('PFU', 'BAREME');

-- AlterTable
ALTER TABLE "UserSettings" ADD COLUMN     "incomeTaxOption" "IncomeTaxOption" NOT NULL DEFAULT 'PFU',
ADD COLUMN     "marginalIncomeTaxRate" DOUBLE PRECISION NOT NULL DEFAULT 0.11,
ADD COLUMN     "socialLeviesRate" DOUBLE PRECISION NOT NULL DEFAULT 0.186;

-- CreateTable
CREATE TABLE "TaxYearSettlement" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaxYearSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TaxYearSettlement_userId_year_key" ON "TaxYearSettlement"("userId", "year");

-- AddForeignKey
ALTER TABLE "TaxYearSettlement" ADD CONSTRAINT "TaxYearSettlement_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
