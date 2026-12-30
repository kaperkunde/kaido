-- Session providers that were proposed and wait for an admin. Only adds.

CREATE TABLE "FixerProposal" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "proposedByName" TEXT NOT NULL,
    "proposedViaMcp" BOOLEAN NOT NULL DEFAULT false,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "problem" TEXT,

    CONSTRAINT "FixerProposal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FixerProposal_url_key" ON "FixerProposal"("url");
