-- A fix that waits for a pull request that is there already. Only adds.

ALTER TABLE "FixRun" ADD COLUMN "waitingForPull" INTEGER;
ALTER TABLE "FixRun" ADD COLUMN "waitedForPulls" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
