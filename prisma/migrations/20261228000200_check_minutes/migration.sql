-- How long a check may run gets a setting for each repository, with the hour
-- it was before. Only adds.

ALTER TABLE "Repo" ADD COLUMN "checkMinutes" INTEGER NOT NULL DEFAULT 60;
