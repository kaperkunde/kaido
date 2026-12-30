-- How much of its usage limit each session provider may use while they are taken
-- in an admin's own order.

ALTER TABLE "FixerConnection" ADD COLUMN "maxPercent" INTEGER NOT NULL DEFAULT 90;
