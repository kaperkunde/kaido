-- A shared repository's issue the AI issue reviewer is still choosing an app for.
ALTER TABLE "Issue" ADD COLUMN "appRouting" BOOLEAN NOT NULL DEFAULT false;
