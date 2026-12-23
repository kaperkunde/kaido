-- AlterTable
ALTER TABLE "FixRun" ADD COLUMN     "protectedFiles" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "protectedWhy" TEXT;

-- AlterTable
ALTER TABLE "PullRun" ADD COLUMN     "protectedFiles" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "protectedWhy" TEXT;
