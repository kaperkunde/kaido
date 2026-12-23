-- Comments for the fixer, the kind and severity of an issue, and a fix run that
-- ends without a change. Only adds: nothing that exists is changed.

CREATE TYPE "IssueKind" AS ENUM ('bug', 'feature', 'question', 'other');
CREATE TYPE "Severity" AS ENUM ('S1', 'S2', 'S3', 'S4');
CREATE TYPE "AbandonReason" AS ENUM ('already_fixed', 'not_a_bug', 'needs_person');

ALTER TYPE "ActivityType" ADD VALUE 'fixer_comment';
ALTER TYPE "FixState" ADD VALUE 'abandoned';

ALTER TABLE "Issue"
  ADD COLUMN "kind" "IssueKind",
  ADD COLUMN "severity" "Severity",
  ADD COLUMN "kindByHand" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "severityByHand" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reviewedKind" "IssueKind",
  ADD COLUMN "reviewedSeverity" "Severity";

ALTER TABLE "FixRun"
  ADD COLUMN "abandonReason" "AbandonReason",
  ADD COLUMN "abandonNote" TEXT,
  ADD COLUMN "abandonSaidAt" TIMESTAMP(3);

ALTER TABLE "Verdict" ADD COLUMN "fixerNote" TEXT;

CREATE TABLE "FixerDelivery" (
  "commentId" TEXT NOT NULL,
  "fixRunId" TEXT NOT NULL,
  "sentAt" TIMESTAMP(3),
  "failed" BOOLEAN NOT NULL DEFAULT false,

  CONSTRAINT "FixerDelivery_pkey" PRIMARY KEY ("commentId", "fixRunId")
);

CREATE INDEX "FixerDelivery_fixRunId_idx" ON "FixerDelivery"("fixRunId");

ALTER TABLE "FixerDelivery" ADD CONSTRAINT "FixerDelivery_commentId_fkey"
  FOREIGN KEY ("commentId") REFERENCES "ActivityEntry"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FixerDelivery" ADD CONSTRAINT "FixerDelivery_fixRunId_fkey"
  FOREIGN KEY ("fixRunId") REFERENCES "FixRun"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "Issue_orgId_severity_idx" ON "Issue"("orgId", "severity");
