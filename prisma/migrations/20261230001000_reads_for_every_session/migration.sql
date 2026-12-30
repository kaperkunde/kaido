-- Repositories that every session of an organization gets to read: a row of an
-- organization in place of an app. The release before never reads those.

ALTER TABLE "AppReadRepo" ALTER COLUMN "appId" DROP NOT NULL;
ALTER TABLE "AppReadRepo" ADD COLUMN "orgId" TEXT;
ALTER TABLE "AppReadRepo" ADD CONSTRAINT "AppReadRepo_owner_check" CHECK (num_nonnulls("appId", "orgId") = 1);

CREATE INDEX "AppReadRepo_orgId_idx" ON "AppReadRepo"("orgId");

-- GitHub's names ignore case.
CREATE UNIQUE INDEX "AppReadRepo_orgId_fullName_key" ON "AppReadRepo"("orgId", lower("fullName"));

ALTER TABLE "AppReadRepo" ADD CONSTRAINT "AppReadRepo_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
