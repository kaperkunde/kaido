-- Whether a fix for a report by somebody who is not trusted waits for a person.
-- On for everybody, also for organizations that are there already. Only adds.

ALTER TABLE "Organization" ADD COLUMN "askUntrusted" BOOLEAN NOT NULL DEFAULT true;
