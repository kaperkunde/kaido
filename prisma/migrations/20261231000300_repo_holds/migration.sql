-- What each linked repository holds: in a person's words, and as the forge
-- describes it. The release before never reads them.

ALTER TABLE "Repo" ADD COLUMN "holds" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Repo" ADD COLUMN "about" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AppReadRepo" ADD COLUMN "about" TEXT NOT NULL DEFAULT '';
