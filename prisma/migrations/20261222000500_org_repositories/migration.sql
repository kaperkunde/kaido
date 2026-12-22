-- Repositories belong to the organization; apps link to them. Repository ids
-- stay: reports, issues, verdicts and fix runs point at them.

-- CreateTable
CREATE TABLE "AppRepo" (
    "appId" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppRepo_pkey" PRIMARY KEY ("appId","repoId")
);

CREATE INDEX "AppRepo_repoId_idx" ON "AppRepo"("repoId");

INSERT INTO "AppRepo" ("appId", "repoId", "createdAt")
SELECT "appId", "id", "createdAt" FROM "Repo";

ALTER TABLE "Repo"
  ADD COLUMN "orgId" TEXT,
  ADD COLUMN "pullIssues" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "pullBotIssues" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "pullIssuesSince" TIMESTAMP(3);

-- "Pull in bot issues" was the app's; it is now each repository's.
UPDATE "Repo" r
SET "orgId" = a."orgId", "pullBotIssues" = a."pullBotIssues"
FROM "App" a
WHERE a."id" = r."appId";

ALTER TABLE "Repo" ALTER COLUMN "orgId" SET NOT NULL;

DROP INDEX "Repo_appId_fullName_key";
ALTER TABLE "Repo" DROP CONSTRAINT "Repo_appId_fkey";
ALTER TABLE "Repo" DROP COLUMN "appId";
ALTER TABLE "App" DROP COLUMN "pullBotIssues";

CREATE INDEX "Repo_orgId_idx" ON "Repo"("orgId");

-- GitHub names ignore case. Prisma cannot express the index. Kaido has always
-- refused a second spelling, so the check only keeps a start from failing.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "Repo"
    GROUP BY "connectionId", lower("fullName")
    HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX "Repo_connectionId_lower_fullName_key"
      ON "Repo"("connectionId", lower("fullName"));
  ELSE
    RAISE WARNING 'Repo: one repository is linked under two spellings';
  END IF;
END $$;

-- An issue from a shared repository whose app nobody has chosen yet.
ALTER TABLE "Issue"
  ADD COLUMN "appUndecided" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "appSuggestedId" TEXT,
  ADD COLUMN "appReason" TEXT;

-- AddForeignKey
ALTER TABLE "Repo" ADD CONSTRAINT "Repo_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AppRepo" ADD CONSTRAINT "AppRepo_appId_fkey" FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AppRepo" ADD CONSTRAINT "AppRepo_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
