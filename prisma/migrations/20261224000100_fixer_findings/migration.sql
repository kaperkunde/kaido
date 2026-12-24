-- A fixer may file an issue for what stood in its way, and its run may wait
-- for that issue. Only adds.

ALTER TYPE "Channel" ADD VALUE 'fixer';

CREATE TYPE "FindingTarget" AS ENUM ('app', 'kaido');
CREATE TYPE "FindingHold" AS ENUM ('no_app', 'several_apps', 'private', 'chain', 'refused');

ALTER TABLE "InstallSettings" ADD COLUMN "kaidoProblemsAppId" TEXT;
ALTER TABLE "FixRun" ADD COLUMN "waitingForIssueId" TEXT;
ALTER TABLE "PullRun" ADD COLUMN "waitingForIssueId" TEXT;

CREATE TABLE "FixerFinding" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "fixRunId" TEXT,
    "pullRunId" TEXT,
    "target" "FindingTarget" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "issueId" TEXT,
    "held" "FindingHold",
    "waitedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixerFinding_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FixerFinding_fixRunId_key_key" ON "FixerFinding"("fixRunId", "key");
CREATE UNIQUE INDEX "FixerFinding_pullRunId_key_key" ON "FixerFinding"("pullRunId", "key");
CREATE INDEX "FixerFinding_issueId_idx" ON "FixerFinding"("issueId");
CREATE INDEX "FixerFinding_key_idx" ON "FixerFinding"("key");
CREATE INDEX "FixRun_waitingForIssueId_idx" ON "FixRun"("waitingForIssueId");
CREATE INDEX "PullRun_waitingForIssueId_idx" ON "PullRun"("waitingForIssueId");

ALTER TABLE "InstallSettings" ADD CONSTRAINT "InstallSettings_kaidoProblemsAppId_fkey" FOREIGN KEY ("kaidoProblemsAppId") REFERENCES "App"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FixRun" ADD CONSTRAINT "FixRun_waitingForIssueId_fkey" FOREIGN KEY ("waitingForIssueId") REFERENCES "Issue"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PullRun" ADD CONSTRAINT "PullRun_waitingForIssueId_fkey" FOREIGN KEY ("waitingForIssueId") REFERENCES "Issue"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FixerFinding" ADD CONSTRAINT "FixerFinding_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FixerFinding" ADD CONSTRAINT "FixerFinding_fixRunId_fkey" FOREIGN KEY ("fixRunId") REFERENCES "FixRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FixerFinding" ADD CONSTRAINT "FixerFinding_pullRunId_fkey" FOREIGN KEY ("pullRunId") REFERENCES "PullRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FixerFinding" ADD CONSTRAINT "FixerFinding_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "Issue"("id") ON DELETE SET NULL ON UPDATE CASCADE;
