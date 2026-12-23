-- The fixer may judge open pull requests by the team's rule: merge, close or
-- leave each for a person. Off until an admin turns it on. Only adds.

CREATE TYPE "PullVerdict" AS ENUM ('merge', 'fix', 'close', 'person');
ALTER TYPE "PullRunState" ADD VALUE 'closed' AFTER 'merged';

ALTER TABLE "Organization" ADD COLUMN "pullJudge" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "App" ADD COLUMN "pullRule" TEXT NOT NULL DEFAULT '';
ALTER TABLE "PullRun" ADD COLUMN "judging" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PullRun" ADD COLUMN "verdict" "PullVerdict";
ALTER TABLE "PullRun" ADD COLUMN "reason" TEXT;
