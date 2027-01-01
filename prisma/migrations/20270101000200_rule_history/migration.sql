-- Every change to the rules and instructions of a team, for a history with undo.

-- CreateEnum
CREATE TYPE "RuleKind" AS ENUM ('triage', 'fixer', 'pulls');

-- CreateTable
CREATE TABLE "RuleChange" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" "RuleKind" NOT NULL,
    "appId" TEXT,
    "repoId" TEXT,
    "before" TEXT NOT NULL,
    "after" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "viaMcp" BOOLEAN NOT NULL DEFAULT false,
    "client" TEXT,
    "undoOf" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuleChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RuleChange_orgId_createdAt_idx" ON "RuleChange"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "RuleChange_appId_idx" ON "RuleChange"("appId");

-- CreateIndex
CREATE INDEX "RuleChange_repoId_idx" ON "RuleChange"("repoId");

-- AddForeignKey
ALTER TABLE "RuleChange" ADD CONSTRAINT "RuleChange_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleChange" ADD CONSTRAINT "RuleChange_appId_fkey" FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleChange" ADD CONSTRAINT "RuleChange_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "Repo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

