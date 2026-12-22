-- Every open issue of a repository is pulled in once. Null importedAt means that
-- has not happened, which is so for every repository there is.
ALTER TABLE "Repo" ADD COLUMN "importedAt" TIMESTAMP(3),
ADD COLUMN "importTriedAt" TIMESTAMP(3),
ADD COLUMN "importError" TEXT,
DROP COLUMN "pullIssuesSince";
