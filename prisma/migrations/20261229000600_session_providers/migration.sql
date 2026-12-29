-- Several session providers for the fixer. Only adds: the one from the
-- environment keeps its row and works as before.

CREATE TYPE "FixerChoice" AS ENUM ('automatic', 'order');

ALTER TABLE "InstallSettings" ADD COLUMN "fixerChoice" "FixerChoice" NOT NULL DEFAULT 'automatic';

ALTER TABLE "FixerConnection" ADD COLUMN "url" TEXT,
ADD COLUMN "tokenBox" TEXT,
ADD COLUMN "name" TEXT,
ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "privateRepos" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "uncapped" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "signsIn" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "usage" JSONB;

ALTER TABLE "FixRun" ADD COLUMN "fixerId" TEXT,
ADD COLUMN "fixerName" TEXT,
ADD COLUMN "fixerModel" TEXT,
ADD COLUMN "fixerWhy" TEXT,
ADD COLUMN "failedFixers" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "PullRun" ADD COLUMN "fixerId" TEXT,
ADD COLUMN "fixerName" TEXT,
ADD COLUMN "fixerModel" TEXT,
ADD COLUMN "fixerWhy" TEXT,
ADD COLUMN "failedFixers" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "Repo" ADD COLUMN "fixerEnvironments" JSONB NOT NULL DEFAULT '{}';
