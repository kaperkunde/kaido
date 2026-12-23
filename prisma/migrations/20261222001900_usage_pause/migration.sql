-- AlterTable
ALTER TABLE "FixerConnection" ADD COLUMN     "limitResetsAt" TIMESTAMP(3),
ADD COLUMN     "limitTriedAt" TIMESTAMP(3),
ADD COLUMN     "limitPercent" INTEGER,
ADD COLUMN     "limitedAt" TIMESTAMP(3),
ADD COLUMN     "nextStartAt" TIMESTAMP(3),
ADD COLUMN     "pausedAt" TIMESTAMP(3),
ADD COLUMN     "pausedBy" TEXT;

-- AlterTable
ALTER TABLE "PullRun" ADD COLUMN     "heardAt" TIMESTAMP(3),
ADD COLUMN     "limitedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "FixRun" ADD COLUMN     "limitedAt" TIMESTAMP(3);
