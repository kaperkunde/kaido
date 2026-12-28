-- When a review run last showed that its process works on it. Only adds: null
-- is a run of a version that did not say so.

ALTER TABLE "ReviewRun" ADD COLUMN "aliveAt" TIMESTAMP(3);
