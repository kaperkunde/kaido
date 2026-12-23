import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "@/test/db"

// Three fixes at once for a new repository; one that exists keeps its number.

const CHANGE = "20261223000500_parallel_fixes_default"

const OLD_DATA = `
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "ForgeConnection" ("id","orgId","provider","label")
    VALUES ('con1','org1','github','acme');
  INSERT INTO "Repo" ("id","orgId","connectionId","fullName")
    VALUES ('a','org1','con1','acme/untouched');
  INSERT INTO "Repo" ("id","orgId","connectionId","fullName","parallelFixes")
    VALUES ('b','org1','con1','acme/chosen',2);
`

describe("raising the default of fixes at once", () => {
  it("changes new repositories only", async () => {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((m) => m.name === CHANGE)
    expect(at).toBeGreaterThan(0)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(OLD_DATA)
    await pg.exec(all[at]!.sql)
    await pg.exec(`INSERT INTO "Repo" ("id","orgId","connectionId","fullName")
      VALUES ('c','org1','con1','acme/new')`)
    expect(
      (await pg.query(`SELECT "id","parallelFixes" FROM "Repo" ORDER BY "id"`))
        .rows,
    ).toEqual([
      { id: "a", parallelFixes: 1 },
      { id: "b", parallelFixes: 2 },
      { id: "c", parallelFixes: 3 },
    ])
    await pg.close()
  })
})
