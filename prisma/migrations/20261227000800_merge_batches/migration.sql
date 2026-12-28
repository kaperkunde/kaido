-- CreateEnum
CREATE TYPE "MergeBatchState" AS ENUM ('waiting', 'building', 'testing', 'landing', 'landed', 'split', 'failed', 'stopped', 'proven');

-- AlterTable
ALTER TABLE "Repo" ADD COLUMN     "batchMax" INTEGER NOT NULL DEFAULT 4,
ADD COLUMN     "batchProven" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "batching" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "slowChecks" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "MergeBatch" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "base" TEXT NOT NULL,
    "activeKey" TEXT,
    "state" "MergeBatchState" NOT NULL,
    "trial" BOOLEAN NOT NULL DEFAULT false,
    "parentId" TEXT,
    "half" INTEGER NOT NULL DEFAULT 0,
    "control" BOOLEAN NOT NULL DEFAULT false,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "checks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "members" JSONB NOT NULL DEFAULT '[]',
    "branch" TEXT NOT NULL,
    "baseSha" TEXT,
    "sha" TEXT,
    "failing" JSONB,
    "testingAt" TIMESTAMP(3),
    "runningAt" TIMESTAMP(3),
    "busyAt" TIMESTAMP(3),
    "queued" BOOLEAN NOT NULL DEFAULT false,
    "outcome" TEXT,
    "error" TEXT,
    "cleaned" BOOLEAN NOT NULL DEFAULT false,
    "timeline" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "MergeBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MergeEntry" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "base" TEXT NOT NULL,
    "headSha" TEXT NOT NULL,
    "pullRunId" TEXT,
    "fixRunId" TEXT,
    "files" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "alone" BOOLEAN NOT NULL DEFAULT false,
    "workflows" BOOLEAN NOT NULL DEFAULT false,
    "batchId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "readyAt" TIMESTAMP(3) NOT NULL,
    "okAt" TIMESTAMP(3) NOT NULL,
    "redBase" TEXT,
    "redAt" TIMESTAMP(3),
    "verdict" JSONB,

    CONSTRAINT "MergeEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MergeBatch_activeKey_key" ON "MergeBatch"("activeKey");

-- CreateIndex
CREATE INDEX "MergeBatch_repoId_base_createdAt_idx" ON "MergeBatch"("repoId", "base", "createdAt");

-- CreateIndex
CREATE INDEX "MergeEntry_batchId_idx" ON "MergeEntry"("batchId");

-- CreateIndex
CREATE INDEX "MergeEntry_pullRunId_idx" ON "MergeEntry"("pullRunId");

-- CreateIndex
CREATE INDEX "MergeEntry_fixRunId_idx" ON "MergeEntry"("fixRunId");

-- CreateIndex
CREATE UNIQUE INDEX "MergeEntry_repoId_prNumber_key" ON "MergeEntry"("repoId", "prNumber");

-- AddForeignKey
ALTER TABLE "MergeBatch" ADD CONSTRAINT "MergeBatch_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MergeEntry" ADD CONSTRAINT "MergeEntry_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MergeEntry" ADD CONSTRAINT "MergeEntry_pullRunId_fkey" FOREIGN KEY ("pullRunId") REFERENCES "PullRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MergeEntry" ADD CONSTRAINT "MergeEntry_fixRunId_fkey" FOREIGN KEY ("fixRunId") REFERENCES "FixRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MergeEntry" ADD CONSTRAINT "MergeEntry_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "MergeBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

