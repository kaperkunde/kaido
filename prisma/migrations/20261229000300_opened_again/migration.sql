-- When an issue was last opened again, or moved to another app: what its fix
-- did before that does not count any more.

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN     "openedAt" TIMESTAMP(3);

-- Until now only the issue's history says it.
UPDATE "Issue" i SET "openedAt" = a."at"
FROM (
  SELECT "issueId", MAX("createdAt") AS "at"
  FROM "ActivityEntry"
  WHERE "type" = 'status'
    AND ("body" LIKE 'Reopened%' OR "body" LIKE '% moved this from % to %')
  GROUP BY "issueId"
) a
WHERE a."issueId" = i."id";
