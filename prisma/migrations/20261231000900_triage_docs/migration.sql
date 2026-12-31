-- A triage session looks up what its task leaves out, with a token of its own.

-- AlterTable
ALTER TABLE "TriageSession" ADD COLUMN     "docsHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "TriageSession_docsHash_key" ON "TriageSession"("docsHash");
