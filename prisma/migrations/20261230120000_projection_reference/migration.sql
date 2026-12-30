-- AlterTable
ALTER TABLE "UserSettings" ADD COLUMN     "projectionReferenceRate" DOUBLE PRECISION NOT NULL DEFAULT 0.07,
ADD COLUMN     "projectionReferenceYears" DOUBLE PRECISION NOT NULL DEFAULT 10;
