-- A pull request that only has to wait for a time of the team's rule.

-- AlterTable
ALTER TABLE "PullRun" ADD COLUMN     "ruleKey" TEXT,
ADD COLUMN     "waitsUntil" TIMESTAMP(3);
