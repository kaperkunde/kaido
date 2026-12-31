-- Whether a fix's own session may change the repositories in "companions".
-- The release before never reads it.

ALTER TABLE "Repo" ADD COLUMN "companionsInSession" BOOLEAN NOT NULL DEFAULT false;
