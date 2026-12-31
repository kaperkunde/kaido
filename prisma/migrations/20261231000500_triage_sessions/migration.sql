-- Triage by a session of the fixer's providers, in the queue of the fixes. Off for
-- everybody at first.

-- CreateEnum
CREATE TYPE "TriageBy" AS ENUM ('api', 'sessions');

-- CreateEnum
CREATE TYPE "TriageState" AS ENUM ('queued', 'starting', 'running', 'done', 'failed', 'cancelled');

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "triageBy" "TriageBy" NOT NULL DEFAULT 'api';

-- CreateTable
CREATE TABLE "TriageSession" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "issueId" TEXT NOT NULL,
    "reviewRunId" TEXT NOT NULL,
    "activeKey" TEXT,
    "state" "TriageState" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "seenAt" TIMESTAMP(3),
    "restarts" INTEGER NOT NULL DEFAULT 0,
    "shown" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "askedAgain" BOOLEAN NOT NULL DEFAULT false,
    "bare" JSONB,
    "heardAt" TIMESTAMP(3),
    "limitedAt" TIMESTAMP(3),
    "sessionId" TEXT,
    "sessionUrl" TEXT,
    "fixerId" TEXT,
    "fixerName" TEXT,
    "fixerModel" TEXT,
    "fixerWhy" TEXT,
    "failedFixers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "blockedOn" TEXT,
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TriageSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TriageSession_activeKey_key" ON "TriageSession"("activeKey");

-- CreateIndex
CREATE INDEX "TriageSession_repoId_state_idx" ON "TriageSession"("repoId", "state");

-- CreateIndex
CREATE INDEX "TriageSession_orgId_createdAt_idx" ON "TriageSession"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "TriageSession_reviewRunId_idx" ON "TriageSession"("reviewRunId");

-- CreateIndex
CREATE INDEX "TriageSession_issueId_idx" ON "TriageSession"("issueId");

-- AddForeignKey
ALTER TABLE "TriageSession" ADD CONSTRAINT "TriageSession_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TriageSession" ADD CONSTRAINT "TriageSession_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TriageSession" ADD CONSTRAINT "TriageSession_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TriageSession" ADD CONSTRAINT "TriageSession_reviewRunId_fkey" FOREIGN KEY ("reviewRunId") REFERENCES "ReviewRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

