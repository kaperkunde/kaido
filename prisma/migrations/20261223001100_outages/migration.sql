-- Outages that Uptime Kuma reports. Only adds: nothing that exists is changed.

-- AlterEnum
ALTER TYPE "Channel" ADD VALUE 'monitor';

-- AlterEnum
ALTER TYPE "CloseReason" ADD VALUE 'recovered';

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN     "outage" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "OutageKey" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "OutageKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutageMonitor" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT '',
    "address" TEXT,
    "appId" TEXT,
    "appByHand" BOOLEAN NOT NULL DEFAULT false,
    "ignored" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutageMonitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Outage" (
    "id" TEXT NOT NULL,
    "monitorId" TEXT NOT NULL,
    "issueId" TEXT,
    "message" TEXT NOT NULL DEFAULT '',
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "Outage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OutageKey_keyHash_key" ON "OutageKey"("keyHash");

-- CreateIndex
CREATE INDEX "OutageKey_orgId_idx" ON "OutageKey"("orgId");

-- CreateIndex
CREATE INDEX "OutageMonitor_orgId_idx" ON "OutageMonitor"("orgId");

-- CreateIndex
CREATE INDEX "OutageMonitor_appId_idx" ON "OutageMonitor"("appId");

-- CreateIndex
CREATE UNIQUE INDEX "OutageMonitor_keyId_externalId_key" ON "OutageMonitor"("keyId", "externalId");

-- CreateIndex
CREATE INDEX "Outage_monitorId_startedAt_idx" ON "Outage"("monitorId", "startedAt");

-- CreateIndex
CREATE INDEX "Outage_issueId_idx" ON "Outage"("issueId");

-- CreateIndex
CREATE INDEX "Outage_endedAt_issueId_startedAt_idx" ON "Outage"("endedAt", "issueId", "startedAt");

-- AddForeignKey
ALTER TABLE "OutageKey" ADD CONSTRAINT "OutageKey_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutageMonitor" ADD CONSTRAINT "OutageMonitor_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutageMonitor" ADD CONSTRAINT "OutageMonitor_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "OutageKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutageMonitor" ADD CONSTRAINT "OutageMonitor_appId_fkey" FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Outage" ADD CONSTRAINT "Outage_monitorId_fkey" FOREIGN KEY ("monitorId") REFERENCES "OutageMonitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Outage" ADD CONSTRAINT "Outage_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

