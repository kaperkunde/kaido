-- Branches of fixes that are over go, and those that sessions left are listed.

-- AlterTable
ALTER TABLE "FixRun" ADD COLUMN     "branchSettled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "branchTriedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "BranchRead" (
    "repoId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "triedAt" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "BranchRead_pkey" PRIMARY KEY ("repoId")
);

-- CreateTable
CREATE TABLE "LeftBranch" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "committedAt" TIMESTAMP(3) NOT NULL,
    "keptAt" TIMESTAMP(3),
    "keptBy" TEXT,

    CONSTRAINT "LeftBranch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LeftBranch_repoId_name_key" ON "LeftBranch"("repoId", "name");

-- AddForeignKey
ALTER TABLE "BranchRead" ADD CONSTRAINT "BranchRead_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeftBranch" ADD CONSTRAINT "LeftBranch_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
