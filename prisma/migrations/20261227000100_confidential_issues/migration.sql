-- An issue may be kept with the team: never copied to the forge, nor shown on
-- the portal. Existing issues are not. Only adds.

ALTER TABLE "Issue" ADD COLUMN "confidential" BOOLEAN NOT NULL DEFAULT false;
