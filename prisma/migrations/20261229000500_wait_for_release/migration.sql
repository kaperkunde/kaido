-- A fix that waits for a new version of a package. Only adds.

ALTER TABLE "FixRun" ADD COLUMN "waitPackage" TEXT,
ADD COLUMN "releaseSince" TIMESTAMP(3),
ADD COLUMN "releaseRepoId" TEXT;

ALTER TABLE "FixerFinding" ADD COLUMN "package" TEXT;
