-- A fix, or a run on a pull request, that waits for something outside the code: a free machine, a service
-- that was down. Only adds: nothing that exists is changed.

ALTER TYPE "FixState" ADD VALUE 'waiting_outside';
ALTER TYPE "FixState" ADD VALUE 'passed';

ALTER TABLE "FixRun"
  ADD COLUMN "outsideNote" TEXT,
  ADD COLUMN "outsideSince" TIMESTAMP(3),
  ADD COLUMN "outsideAt" TIMESTAMP(3),
  ADD COLUMN "outsideTries" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "failureKey" TEXT;

ALTER TABLE "PullRun"
  ADD COLUMN "outsideNote" TEXT,
  ADD COLUMN "outsideSince" TIMESTAMP(3),
  ADD COLUMN "outsideAt" TIMESTAMP(3),
  ADD COLUMN "outsideTries" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "failureKey" TEXT;
