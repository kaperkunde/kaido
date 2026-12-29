-- A hold that waits for another issue. Only adds.

ALTER TABLE "Verdict" ADD COLUMN "waitsForId" TEXT;

ALTER TABLE "Verdict" ADD CONSTRAINT "Verdict_waitsForId_fkey" FOREIGN KEY ("waitsForId") REFERENCES "Issue"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Verdict_waitsForId_idx" ON "Verdict"("waitsForId");
