-- A fix that waits for an issue its session named. Only adds.

ALTER TABLE "FixRun" ADD COLUMN "waitedForIssues" TEXT[] DEFAULT ARRAY[]::TEXT[];
