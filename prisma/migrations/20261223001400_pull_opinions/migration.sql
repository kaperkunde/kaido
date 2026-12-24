-- Kaido's opinion on each open pull request, kept with the head commit it is
-- about. Only adds.

ALTER TYPE "PullVerdict" ADD VALUE 'step';

ALTER TABLE "PullRun" ADD COLUMN "toFix" TEXT;

CREATE TABLE "PullOpinion" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "headSha" TEXT NOT NULL,
    "baseRef" TEXT NOT NULL,
    "diff" TEXT,
    "verdict" "PullVerdict",
    "summary" TEXT,
    "step" TEXT,
    "madeAt" TIMESTAMP(3),
    "pending" BOOLEAN NOT NULL DEFAULT true,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "retryAt" TIMESTAMP(3),
    "limited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PullOpinion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PullOpinion_repoId_prNumber_headSha_baseRef_key" ON "PullOpinion"("repoId", "prNumber", "headSha", "baseRef");

ALTER TABLE "PullOpinion" ADD CONSTRAINT "PullOpinion_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
