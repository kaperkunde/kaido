-- An issue can be made confidential after it was filed: what had left Kaido by
-- then, and whether the session at work on it knows. Only adds.

ALTER TABLE "Issue" ADD COLUMN "confidentialLeft" JSONB;
ALTER TABLE "FixRun" ADD COLUMN "toldConfidentialAt" TIMESTAMP(3);
ALTER TABLE "PullRun" ADD COLUMN "toldConfidentialAt" TIMESTAMP(3);

-- The task of a session on an issue filed as confidential already says so.
UPDATE "FixRun" SET "toldConfidentialAt" = COALESCE("FixRun"."startedAt", "FixRun"."createdAt")
FROM "Issue"
WHERE "Issue"."id" = "FixRun"."issueId" AND "Issue"."confidential"
  AND "FixRun"."sessionId" IS NOT NULL;
