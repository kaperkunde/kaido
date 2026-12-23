-- An app that was removed while it has issues or reports is archived. Only adds: every app stays as it is.

ALTER TABLE "App" ADD COLUMN "archivedAt" TIMESTAMP(3);
