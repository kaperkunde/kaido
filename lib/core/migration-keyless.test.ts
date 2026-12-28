import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { expect, it } from "vitest"

import { migrationSql } from "@/test/db"

const CHANGE = "20261228000100_keyless_reports"

it("leaves an app with its portal on without keyless reports", async () => {
  const pg = await PGlite.create({ extensions: { vector } })
  const all = await migrationSql()
  const at = all.findIndex((m) => m.name === CHANGE)
  expect(at).toBeGreaterThan(0)
  for (const { sql } of all.slice(0, at)) await pg.exec(sql)
  await pg.exec(`
    INSERT INTO "Organization" ("id","slug","name") VALUES ('o','acme','Acme');
    INSERT INTO "App" ("id","orgId","slug","name","portalEnabled")
      VALUES ('a','o','app','App',true);
  `)
  await pg.exec(all[at]!.sql)
  expect(
    (await pg.query(`SELECT "portalEnabled","portalKeyless" FROM "App"`)).rows,
  ).toEqual([{ portalEnabled: true, portalKeyless: false }])
  await pg.close()
})
