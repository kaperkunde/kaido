-- A fix run whose session waits for a person, and carries on with the answer.
-- Only adds: nothing that exists is changed.

ALTER TYPE "FixState" ADD VALUE 'paused';

ALTER TABLE "FixRun"
  ADD COLUMN "headSha" TEXT,
  ADD COLUMN "heardAt" TIMESTAMP(3);
