-- What was asked for about a PCP and waits for an admin's yes. Only adds.

CREATE TABLE "PcpProposal" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "proposedByName" TEXT NOT NULL,
    "proposedViaMcp" BOOLEAN NOT NULL DEFAULT false,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PcpProposal_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ToolProposal" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "apps" JSONB NOT NULL,
    "proposedByName" TEXT NOT NULL,
    "proposedViaMcp" BOOLEAN NOT NULL DEFAULT false,
    "proposedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolProposal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PcpProposal_orgId_key" ON "PcpProposal"("orgId");

CREATE INDEX "ToolProposal_orgId_idx" ON "ToolProposal"("orgId");

ALTER TABLE "PcpProposal" ADD CONSTRAINT "PcpProposal_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ToolProposal" ADD CONSTRAINT "ToolProposal_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
