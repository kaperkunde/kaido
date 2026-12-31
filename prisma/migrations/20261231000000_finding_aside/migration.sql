-- A finding that belongs in "repository" and that the run's own work does
-- without. The release before never reads it.

ALTER TABLE "FixerFinding" ADD COLUMN "aside" BOOLEAN NOT NULL DEFAULT false;
