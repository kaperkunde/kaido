-- One state and one owner for each issue, holds that a person ends, the chat
-- and the comments that go to the forge (ARCHITECTURE.md, "One state, one
-- owner"). It adds columns and tables, and two kinds of rows are put right. The
-- version before reads every value that is written here.

-- CreateEnum
CREATE TYPE "MessageFrom" AS ENUM ('person', 'triage', 'fixer', 'kaido', 'forge');

-- CreateEnum
CREATE TYPE "MessageState" AS ENUM ('waiting', 'done', 'failed');

-- CreateEnum
CREATE TYPE "ForgePostState" AS ENUM ('pending', 'sending', 'sent', 'failed');

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN     "answeredAt" TIMESTAMP(3),
ADD COLUMN     "fixerSince" TIMESTAMP(3),
ADD COLUMN     "heldAt" TIMESTAMP(3),
ADD COLUMN     "heldById" TEXT,
ADD COLUMN     "heldByName" TEXT;

-- CreateTable
CREATE TABLE "PullHold" (
    "repoId" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "byId" TEXT,
    "byName" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PullHold_pkey" PRIMARY KEY ("repoId","prNumber")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "issueId" TEXT,
    "repoId" TEXT,
    "prNumber" INTEGER,
    "from" "MessageFrom" NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT,
    "body" TEXT NOT NULL,
    "comment" BOOLEAN NOT NULL DEFAULT false,
    "state" "MessageState" NOT NULL DEFAULT 'done',
    "activityId" TEXT,
    "fixRunId" TEXT,
    "pullRunId" TEXT,
    "sentAt" TIMESTAMP(3),
    "forgeRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ForgePost" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "issueId" TEXT,
    "repoId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "state" "ForgePostState" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "ForgePost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Message_forgeRef_key" ON "Message"("forgeRef");

-- CreateIndex
CREATE INDEX "Message_issueId_createdAt_idx" ON "Message"("issueId", "createdAt");

-- CreateIndex
CREATE INDEX "Message_repoId_prNumber_createdAt_idx" ON "Message"("repoId", "prNumber", "createdAt");

-- CreateIndex
CREATE INDEX "Message_state_createdAt_idx" ON "Message"("state", "createdAt");

-- CreateIndex
CREATE INDEX "ForgePost_state_nextAttemptAt_idx" ON "ForgePost"("state", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "ForgePost_repoId_number_idx" ON "ForgePost"("repoId", "number");

-- CreateIndex
CREATE INDEX "ForgePost_issueId_idx" ON "ForgePost"("issueId");

-- AddForeignKey
ALTER TABLE "PullHold" ADD CONSTRAINT "PullHold_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForgePost" ADD CONSTRAINT "ForgePost_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForgePost" ADD CONSTRAINT "ForgePost_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForgePost" ADD CONSTRAINT "ForgePost_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- The fixer keeps what it began on. A run in a repository that the issue's app
-- does not use is from before the issue moved to that app.
UPDATE "Issue" i SET "fixerSince" = r."since"
FROM (
  SELECT f."issueId", MIN(f."startedAt") AS "since"
  FROM "FixRun" f
  JOIN "Issue" own ON own."id" = f."issueId"
  JOIN "AppRepo" a ON a."appId" = own."appId" AND a."repoId" = f."repoId"
  WHERE NOT f."reproduceOnly" AND f."startedAt" IS NOT NULL
  GROUP BY f."issueId"
) r
WHERE r."issueId" = i."id";

-- A person's hold that waits for no other issue is one until they press Resume.
UPDATE "Issue" i SET
  "heldAt" = v."createdAt",
  "heldById" = v."decidedById",
  "heldByName" = (SELECT u."name" FROM "User" u WHERE u."id" = v."decidedById")
FROM (
  SELECT DISTINCT ON ("issueId") "issueId", "kind", "waitsForId",
    "decidedById", "createdAt"
  FROM "Verdict"
  WHERE "state" <> 'replaced'
  ORDER BY "issueId", "createdAt" DESC, "id" DESC
) v
WHERE v."issueId" = i."id"
  AND i."status" = 'open'
  AND v."kind" = 'hold'
  AND v."waitsForId" IS NULL
  AND v."decidedById" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "FixRun" f
    WHERE f."issueId" = i."id" AND f."createdAt" > v."createdAt"
  );

-- A run whose pull request a person merges still has its issue, whichever way it
-- came to that.
UPDATE "Issue" i SET "status" = 'fix_running'
WHERE i."status" = 'open'
  AND i."heldAt" IS NULL
  AND (
    SELECT f."state" FROM "FixRun" f
    WHERE f."issueId" = i."id" AND NOT f."reproduceOnly"
    ORDER BY f."number" DESC LIMIT 1
  ) = 'pr_for_human';
