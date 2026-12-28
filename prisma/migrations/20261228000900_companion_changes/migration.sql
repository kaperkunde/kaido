-- A fixer may ask for a change in another repository, which a session of its
-- own makes there. Only adds; no repository is approved ahead.

ALTER TYPE "FindingHold" ADD VALUE 'no_repo';

ALTER TABLE "FixerFinding" ADD COLUMN "repository" TEXT;
ALTER TABLE "FixerFinding" ADD COLUMN "wait" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Repo" ADD COLUMN "companions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
