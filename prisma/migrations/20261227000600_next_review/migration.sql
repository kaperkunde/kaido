-- One review at a time a person chose, before the schedule goes on. Only adds.

ALTER TABLE "Organization" ADD COLUMN "reviewNextAt" TIMESTAMP(3);
