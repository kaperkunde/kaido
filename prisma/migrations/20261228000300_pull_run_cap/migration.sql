ALTER TABLE "Organization" ADD COLUMN "pullRunsPerDay" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_pullRunsPerDay_check" CHECK ("pullRunsPerDay" BETWEEN 1 AND 1000);
