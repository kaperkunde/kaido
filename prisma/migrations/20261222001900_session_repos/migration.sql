-- The repositories a fix session gets to read beside the one it fixes.
-- Only adds: nothing that exists is changed.

ALTER TABLE "Repo" ADD COLUMN "private" BOOLEAN;
ALTER TABLE "Verdict" ADD COLUMN "reads" JSONB;
ALTER TABLE "FixRun" ADD COLUMN "reads" JSONB;

CREATE TABLE "AppReadRepo" (
    "id" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "holds" TEXT NOT NULL DEFAULT '',
    "private" BOOLEAN,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppReadRepo_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AppReadRepo_appId_idx" ON "AppReadRepo"("appId");

-- GitHub's names ignore case.
CREATE UNIQUE INDEX "AppReadRepo_appId_fullName_key" ON "AppReadRepo"("appId", lower("fullName"));

ALTER TABLE "AppReadRepo" ADD CONSTRAINT "AppReadRepo_appId_fkey" FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE CASCADE ON UPDATE CASCADE;
