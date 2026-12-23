-- CreateEnum
CREATE TYPE "MainCheckState" AS ENUM ('passing', 'failing', 'running');

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN     "mainBranch" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MainBranchRead" (
    "repoId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "triedAt" TIMESTAMP(3),
    "staleAt" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "MainBranchRead_pkey" PRIMARY KEY ("repoId")
);

-- CreateTable
CREATE TABLE "MainBranchCheck" (
    "id" TEXT NOT NULL,
    "repoId" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "workflow" BOOLEAN NOT NULL,
    "state" "MainCheckState" NOT NULL,
    "running" BOOLEAN NOT NULL DEFAULT false,
    "suiteId" TEXT,
    "latest" JSONB NOT NULL,
    "first" JSONB,
    "step" TEXT,
    "output" TEXT,
    "issueId" TEXT,
    "recordedAt" TIMESTAMP(3),

    CONSTRAINT "MainBranchCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MainBranchCheck_issueId_idx" ON "MainBranchCheck"("issueId");

-- CreateIndex
CREATE UNIQUE INDEX "MainBranchCheck_repoId_branch_key_key" ON "MainBranchCheck"("repoId", "branch", "key");

-- AddForeignKey
ALTER TABLE "MainBranchRead" ADD CONSTRAINT "MainBranchRead_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MainBranchCheck" ADD CONSTRAINT "MainBranchCheck_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MainBranchCheck" ADD CONSTRAINT "MainBranchCheck_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE SET NULL ON UPDATE CASCADE;
