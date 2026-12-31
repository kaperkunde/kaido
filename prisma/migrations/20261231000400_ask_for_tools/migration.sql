-- Fixers may ask for tools of a connected PCP unless a person turned that off.
-- The switch began off, so off did not say whether anybody chose it. It was once
-- on where something is left that only an app with it on can have: there
-- somebody turned it off, and it stays off. The release before reads the column
-- as this one does.

ALTER TABLE "App" ALTER COLUMN "fixerTools" SET DEFAULT true;

UPDATE "App" a SET "fixerTools" = true
WHERE NOT a."fixerTools"
  AND COALESCE(cardinality(a."allowedTools"), 0) = 0
  AND NOT EXISTS (SELECT 1 FROM "AllowedTool" t WHERE t."appId" = a."id")
  AND NOT EXISTS (
    SELECT 1 FROM "Issue" i JOIN "FixRun" r ON r."issueId" = i."id"
    WHERE i."appId" = a."id" AND (
      EXISTS (SELECT 1 FROM "ToolKey" k WHERE k."fixRunId" = r."id")
      OR EXISTS (SELECT 1 FROM "ToolCall" c WHERE c."fixRunId" = r."id")
      OR EXISTS (
        SELECT 1 FROM "AccessRequest" q
        WHERE q."fixRunId" = r."id" AND q."kind" = 'tool'
      )
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM "Issue" i JOIN "Verdict" v ON v."issueId" = i."id"
    WHERE i."appId" = a."id"
      AND (v."tools" IS NOT NULL OR v."recommended" -> 'tools' IS NOT NULL)
  );
