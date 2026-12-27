-- The key a session asks a person with, one for each run. Only adds.

CREATE TABLE "AskKey" (
    "id" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "fixRunId" TEXT,
    "pullRunId" TEXT,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "asked" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AskKey_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AskKey_keyHash_key" ON "AskKey"("keyHash");
CREATE UNIQUE INDEX "AskKey_fixRunId_key" ON "AskKey"("fixRunId");
CREATE UNIQUE INDEX "AskKey_pullRunId_key" ON "AskKey"("pullRunId");

ALTER TABLE "AskKey" ADD CONSTRAINT "AskKey_fixRunId_fkey" FOREIGN KEY ("fixRunId") REFERENCES "FixRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AskKey" ADD CONSTRAINT "AskKey_pullRunId_fkey" FOREIGN KEY ("pullRunId") REFERENCES "PullRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
