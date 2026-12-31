-- A change asked for in another repository can get another interface after it
-- was filed: when that was, and up to when a run's session knows of it. The
-- release before never reads them.

ALTER TABLE "FixerFinding" ADD COLUMN "changedAt" TIMESTAMP(3);
ALTER TABLE "FixRun" ADD COLUMN "toldChangeAt" TIMESTAMP(3);
