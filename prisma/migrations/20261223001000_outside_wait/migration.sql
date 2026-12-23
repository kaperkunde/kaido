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

-- A fix that is with a person may hold a commit that is not Kaido's own,
-- recorded before Kaido looked at who pushed. A person merges those.
UPDATE "FixRun" SET "strategy" = 'pr', "deliveryByRules" = false
WHERE "state" = 'pr_for_human' AND "strategy" = 'merge_dev';
