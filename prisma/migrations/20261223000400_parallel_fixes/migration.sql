-- Several fixes at once in one repository, and a fix that waits for another.
-- Only adds: nothing that exists is changed.

CREATE TYPE "WaitUntil" AS ENUM ('merged', 'pull_request');

ALTER TABLE "Repo" ADD COLUMN "parallelFixes" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "FixRun"
  ADD COLUMN "waitingForId" TEXT,
  ADD COLUMN "waitUntil" "WaitUntil",
  ADD COLUMN "waitNote" TEXT,
  ADD COLUMN "waitingSince" TIMESTAMP(3),
  ADD COLUMN "waitedFor" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "buildsOnId" TEXT,
  ADD COLUMN "buildsOnSha" TEXT;

ALTER TABLE "FixRun" ADD CONSTRAINT "FixRun_waitingForId_fkey" FOREIGN KEY ("waitingForId") REFERENCES "FixRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FixRun" ADD CONSTRAINT "FixRun_buildsOnId_fkey" FOREIGN KEY ("buildsOnId") REFERENCES "FixRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
