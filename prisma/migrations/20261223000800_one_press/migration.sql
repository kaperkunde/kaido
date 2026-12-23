-- AlterTable
ALTER TABLE "PullRun" ADD COLUMN     "failures" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "heldById" TEXT,
ADD COLUMN     "closeWhy" TEXT;
