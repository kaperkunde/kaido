-- AlterTable
ALTER TABLE "ReviewRun" ADD COLUMN     "pending" TEXT[] DEFAULT ARRAY[]::TEXT[];
