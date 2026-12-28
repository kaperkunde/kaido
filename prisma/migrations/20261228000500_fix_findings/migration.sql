-- Whether a fix for what the fixer filed itself starts without a person. Off
-- for everybody but the organization that asked for it. Only adds.

ALTER TABLE "Organization" ADD COLUMN "fixFindings" BOOLEAN NOT NULL DEFAULT false;

UPDATE "Organization" SET "fixFindings" = true WHERE "slug" = 'kaperkunde';
