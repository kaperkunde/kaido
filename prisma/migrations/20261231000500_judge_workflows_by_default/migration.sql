-- The model judges workflow changes in repositories that are added from now on.
-- Those there already keep what they are set to.

ALTER TABLE "Repo" ALTER COLUMN "judgeWorkflows" SET DEFAULT true;
