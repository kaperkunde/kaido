-- AlterEnum
ALTER TYPE "PullRunState" ADD VALUE 'closed';

-- AlterTable
ALTER TABLE "PullRun" ADD COLUMN     "awaits" JSONB,
ADD COLUMN     "keep" BOOLEAN NOT NULL DEFAULT false;

-- Until now nothing in this state needed a person: what stands here is left
-- over from the queue, as "not signed in", and would hold the merge.
UPDATE "PullRun" SET "blockedOn" = NULL WHERE "state" = 'checking';
