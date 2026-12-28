-- One text for the fixer that holds for every repository of an organization,
-- beside what each repository adds.

ALTER TABLE "Organization" ADD COLUMN "fixInstructions" TEXT NOT NULL DEFAULT '';

-- One organization had written the same text on shared code into its
-- repositories. It becomes the general one, and goes where it stood, also in
-- front of or after other words. The repository of the shared code keeps its
-- own. Nobody else's words are touched.
WITH "shared" AS (
    SELECT r."orgId", btrim(r."fixerInstructions", E' \n\r\t') AS "text"
    FROM "Repo" r JOIN "Organization" o ON o."id" = r."orgId"
    WHERE o."slug" = 'kaperkunde'
      AND r."fullName" <> 'kaperkunde/common-public'
      AND btrim(r."fixerInstructions", E' \n\r\t') LIKE 'Shared code%'
      AND length(btrim(r."fixerInstructions", E' \n\r\t')) <= 2000
    GROUP BY 1, 2
    HAVING count(*) > 1
    ORDER BY count(*) DESC, 2
    LIMIT 1
)
UPDATE "Organization" o SET "fixInstructions" = s."text"
FROM "shared" s WHERE o."id" = s."orgId";

UPDATE "Repo" r
SET "fixerInstructions" = btrim(replace(r."fixerInstructions", o."fixInstructions", ''), E' \n\r\t')
FROM "Organization" o
WHERE o."id" = r."orgId"
  AND o."fixInstructions" <> ''
  AND r."fullName" <> 'kaperkunde/common-public'
  AND strpos(r."fixerInstructions", o."fixInstructions") > 0;
