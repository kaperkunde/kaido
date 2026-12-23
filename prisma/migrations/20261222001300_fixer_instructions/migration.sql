-- A repository's standing instructions for its fixer. Only adds.

ALTER TABLE "Repo" ADD COLUMN "fixerInstructions" TEXT NOT NULL DEFAULT '';
