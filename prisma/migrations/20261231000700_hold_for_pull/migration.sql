-- A hold can wait for a pull request.

-- AlterTable
ALTER TABLE "Verdict" ADD COLUMN     "pullEnded" TEXT,
ADD COLUMN     "pullLookedAt" TIMESTAMP(3),
ADD COLUMN     "waitsForPull" INTEGER,
ADD COLUMN     "waitsForRepoId" TEXT;

-- CreateIndex
CREATE INDEX "Verdict_waitsForRepoId_waitsForPull_idx" ON "Verdict"("waitsForRepoId", "waitsForPull");

-- AddForeignKey
ALTER TABLE "Verdict" ADD CONSTRAINT "Verdict_waitsForRepoId_fkey" FOREIGN KEY ("waitsForRepoId") REFERENCES "Repo"("id") ON DELETE SET NULL ON UPDATE CASCADE;
