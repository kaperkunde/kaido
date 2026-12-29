-- Repositories and tools that a fix run asks for beside what it has. Only adds.

CREATE TYPE "AccessKind" AS ENUM ('repository', 'tool');

CREATE TYPE "AccessState" AS ENUM ('waiting', 'granted', 'declined', 'cancelled');

ALTER TABLE "Verdict" ADD COLUMN     "tools" JSONB;

CREATE TABLE "AccessRequest" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "fixRunId" TEXT NOT NULL,
    "kind" "AccessKind" NOT NULL,
    "name" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "state" "AccessState" NOT NULL DEFAULT 'waiting',
    "private" BOOLEAN,
    "tier" TEXT,
    "inputSchema" TEXT,
    "inSession" BOOLEAN NOT NULL DEFAULT false,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccessRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AccessRequest_fixRunId_kind_name_key" ON "AccessRequest"("fixRunId", "kind", "name");

CREATE INDEX "AccessRequest_orgId_state_idx" ON "AccessRequest"("orgId", "state");

ALTER TABLE "AccessRequest" ADD CONSTRAINT "AccessRequest_fixRunId_fkey" FOREIGN KEY ("fixRunId") REFERENCES "FixRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
