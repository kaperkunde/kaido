-- What the main branch is, and which branches of the fix setup it has gone
-- beyond. Only adds.

ALTER TABLE "PullRequestSnapshot" ADD COLUMN "mainBranch" TEXT;
ALTER TABLE "PullRequestSnapshot" ADD COLUMN "overtaken" TEXT[] DEFAULT ARRAY[]::TEXT[];
