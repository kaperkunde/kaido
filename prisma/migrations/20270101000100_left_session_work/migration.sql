-- What a session that may still be at work works on: no other one starts there
-- meanwhile. The release before never reads these.

-- AlterTable
ALTER TABLE "LeftSession" ADD COLUMN     "issueId" TEXT,
ADD COLUMN     "prNumber" INTEGER,
ADD COLUMN     "repoId" TEXT;

-- CreateIndex
CREATE INDEX "LeftSession_repoId_idx" ON "LeftSession"("repoId");
