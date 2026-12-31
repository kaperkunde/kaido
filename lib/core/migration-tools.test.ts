import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { expect, it } from "vitest"

import { migrationSql } from "@/test/db"

const CHANGE = "20261231000400_ask_for_tools"

it("lets fixers ask for tools, but not where that was turned off", async () => {
  const pg = await PGlite.create({ extensions: { vector } })
  const all = await migrationSql()
  const at = all.findIndex((m) => m.name === CHANGE)
  expect(at).toBeGreaterThan(0)
  for (const { sql } of all.slice(0, at)) await pg.exec(sql)
  // Each is off. All but the first two have something from when it was on.
  const left = ["listed", "listed-before", "key", "call", "access"]
  const triaged = ["named", "recommended"]
  const off = [...left, ...triaged]
  const apps = ["new", "used", ...off]
  await pg.exec(`
    INSERT INTO "Organization" ("id","slug","name") VALUES ('o','acme','Acme');
    INSERT INTO "ForgeConnection" ("id","orgId","provider","label") VALUES ('f','o','github','acme');
    INSERT INTO "Repo" ("id","orgId","connectionId","fullName") VALUES ('r','o','f','acme/app');
    ${apps
      .map(
        (id, i) => `
    INSERT INTO "App" ("id","orgId","slug","name") VALUES ('${id}','o','${id}','App');
    INSERT INTO "Issue" ("id","orgId","appId","number","updatedAt") VALUES ('${id}','o','${id}',${i + 1},now());
    INSERT INTO "FixRun" ("id","orgId","number","issueId","repoId","strategy","baseBranch","state","updatedAt")
      VALUES ('${id}','o',${i + 1},'${id}','r','pr','main','merged',now());`,
      )
      .join("")}
    INSERT INTO "App" ("id","orgId","slug","name","fixerTools") VALUES ('on','o','on','App',true);
    INSERT INTO "AllowedTool" ("appId","tool","tier","inputSchema") VALUES ('listed','docs/find','read','{}');
    UPDATE "App" SET "allowedTools" = '{docs/find}' WHERE "id" = 'listed-before';
    INSERT INTO "ToolKey" ("id","fixRunId") VALUES ('k','key');
    INSERT INTO "ToolCall" ("id","orgId","fixRunId","tool","tier","args","why") VALUES ('c','o','call','docs/find','read','{}','w');
    INSERT INTO "AccessRequest" ("id","orgId","fixRunId","kind","name","why") VALUES
      ('t','o','access','tool','docs/find','w'),
      ('r','o','used','repository','acme/lib','w');
    INSERT INTO "Verdict" ("id","issueId","source","kind","tools","recommended") VALUES
      ('n','named','ai','fix','[]',NULL),
      ('m','recommended','ai','human_review',NULL,'{"kind":"fix","tools":[]}'),
      ('u','used','ai','human_review',NULL,'{"kind":"fix"}');
  `)
  await pg.exec(all[at]!.sql)
  await pg.exec(
    `INSERT INTO "App" ("id","orgId","slug","name") VALUES ('later','o','later','App')`,
  )
  const { rows } = await pg.query<{ id: string; fixerTools: boolean }>(
    `SELECT "id","fixerTools" FROM "App"`,
  )
  const ids = (on: boolean) =>
    rows
      .filter((row) => row.fixerTools === on)
      .map((row) => row.id)
      .sort()
  expect(ids(true)).toEqual(["later", "new", "on", "used"])
  expect(ids(false)).toEqual(off.sort())
  await pg.close()
})
