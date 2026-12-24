-- New issues may be reviewed as they come in, without waiting for the
-- schedule. Off until an admin turns it on. Only adds.

ALTER TYPE "ReviewTrigger" ADD VALUE 'arrival';

ALTER TABLE "Organization" ADD COLUMN "reviewOnArrival" BOOLEAN NOT NULL DEFAULT false;
