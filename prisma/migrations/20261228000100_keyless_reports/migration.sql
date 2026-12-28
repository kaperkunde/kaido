-- Reports without a key get a switch of their own, off for every app, and are
-- told apart from those of the portal's form. Only adds.

ALTER TABLE "App" ADD COLUMN "portalKeyless" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Report" ADD COLUMN "keyless" BOOLEAN NOT NULL DEFAULT false;
