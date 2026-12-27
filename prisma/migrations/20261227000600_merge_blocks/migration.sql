-- Why a merge waits for a person, what the GitHub App may do, and whether Kaido
-- merges a repository's workflow changes. Only adds.

ALTER TABLE "PullRun" ADD COLUMN "stuck" JSONB;

ALTER TABLE "Repo" ADD COLUMN "mergeWorkflows" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "ForgeConnection" ADD COLUMN "mayWorkflows" BOOLEAN,
ADD COLUMN "appPage" TEXT,
ADD COLUMN "installationPage" TEXT,
ADD COLUMN "grantReadAt" TIMESTAMP(3);
