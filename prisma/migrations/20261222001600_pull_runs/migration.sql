-- CreateEnum
CREATE TYPE "PullRunState" AS ENUM ('queued', 'starting', 'running', 'blocked', 'checking', 'merging', 'merged', 'passed', 'stopped', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "PullRunTrigger" AS ENUM ('schedule', 'button', 'merge');

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "pullRule" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "pullCare" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "PullRun" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "activeKey" TEXT,
    "title" TEXT NOT NULL,
    "headRef" TEXT NOT NULL,
    "baseRef" TEXT NOT NULL,
    "state" "PullRunState" NOT NULL DEFAULT 'queued',
    "trigger" "PullRunTrigger" NOT NULL,
    "askedBy" TEXT,
    "merge" BOOLEAN NOT NULL DEFAULT false,
    "mergeBy" TEXT,
    "mayFix" BOOLEAN NOT NULL DEFAULT true,
    "acceptNoChecks" BOOLEAN NOT NULL DEFAULT false,
    "conflicted" BOOLEAN NOT NULL DEFAULT false,
    "missingChecks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "acceptedChecks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fresh" BOOLEAN NOT NULL DEFAULT false,
    "startSha" TEXT NOT NULL,
    "headSha" TEXT NOT NULL,
    "worked" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sessionId" TEXT,
    "sessionUrl" TEXT,
    "blockedOn" TEXT,
    "note" TEXT,
    "outcome" TEXT,
    "error" TEXT,
    "taskText" TEXT,
    "timeline" JSONB NOT NULL DEFAULT '[]',
    "version" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "checkingAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PullRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PullRun_activeKey_key" ON "PullRun"("activeKey");

-- CreateIndex
CREATE INDEX "PullRun_orgId_createdAt_idx" ON "PullRun"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "PullRun_repoId_prNumber_createdAt_idx" ON "PullRun"("repoId", "prNumber", "createdAt");

-- CreateIndex
CREATE INDEX "PullRun_state_idx" ON "PullRun"("state");

-- AddForeignKey
ALTER TABLE "PullRun" ADD CONSTRAINT "PullRun_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRun" ADD CONSTRAINT "PullRun_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
