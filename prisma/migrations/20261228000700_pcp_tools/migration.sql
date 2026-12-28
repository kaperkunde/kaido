-- The connected PCP, whose tools fixers use through Kaido. Only adds.

CREATE TYPE "ToolCallState" AS ENUM ('waiting', 'approved', 'running', 'at_pcp', 'done', 'failed', 'declined', 'cancelled');

ALTER TABLE "App" ADD COLUMN     "allowedTools" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "fixerTools" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "FixRun" ADD COLUMN     "waitingForTools" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "PcpConnection" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "clientId" TEXT NOT NULL,
    "stateHash" TEXT,
    "verifierBox" TEXT,
    "startedById" TEXT,
    "stateExpiresAt" TIMESTAMP(3),
    "tokensBox" TEXT,
    "expiresAt" TIMESTAMP(3),
    "connectedBy" TEXT,
    "connectedAt" TIMESTAMP(3),
    "lostAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PcpConnection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ToolKey" (
    "id" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "fixRunId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolKey_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ToolCall" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "fixRunId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "args" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "state" "ToolCallState" NOT NULL DEFAULT 'waiting',
    "asked" BOOLEAN NOT NULL DEFAULT false,
    "decidedBy" TEXT,
    "requestId" TEXT,
    "requestUrl" TEXT,
    "result" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ToolCall_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PcpConnection_orgId_key" ON "PcpConnection"("orgId");

CREATE UNIQUE INDEX "PcpConnection_stateHash_key" ON "PcpConnection"("stateHash");

CREATE UNIQUE INDEX "ToolKey_keyHash_key" ON "ToolKey"("keyHash");

CREATE UNIQUE INDEX "ToolKey_fixRunId_key" ON "ToolKey"("fixRunId");

CREATE INDEX "ToolCall_fixRunId_createdAt_idx" ON "ToolCall"("fixRunId", "createdAt");

CREATE INDEX "ToolCall_orgId_state_idx" ON "ToolCall"("orgId", "state");

ALTER TABLE "PcpConnection" ADD CONSTRAINT "PcpConnection_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ToolKey" ADD CONSTRAINT "ToolKey_fixRunId_fkey" FOREIGN KEY ("fixRunId") REFERENCES "FixRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ToolCall" ADD CONSTRAINT "ToolCall_fixRunId_fkey" FOREIGN KEY ("fixRunId") REFERENCES "FixRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

