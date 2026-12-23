import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "@/test/db"

// The fixer's note on an install that already has runs: they have none.

const ADD = "20261222001400_merge_note"

const OLD_DATA = `
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "App" ("id","orgId","slug","name") VALUES ('app1','org1','aj','AJ');
  INSERT INTO "ForgeConnection" ("id","orgId","provider","label")
    VALUES ('con1','org1','github','acme');
  INSERT INTO "Repo" ("id","orgId","connectionId","fullName","fixingEnabled")
    VALUES ('repo1','org1','con1','acme/AJ',true);
  INSERT INTO "Issue" ("id","orgId","appId","number","lastReportAt","kind")
    VALUES ('iss1','org1','app1',1,now(),'bug');
  INSERT INTO "FixRun" ("id","orgId","number","issueId","repoId","strategy",
      "baseBranch","state","updatedAt")
    VALUES ('run1','org1',1,'iss1','repo1','pr','main','queued',now());
`

describe("adding the fixer's note to existing rows", () => {
  it("leaves every run without one", async () => {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((m) => m.name === ADD)
    expect(at).toBeGreaterThan(0)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(OLD_DATA)
    await pg.exec(all[at]!.sql)
    expect(
      (await pg.query(`SELECT "id","state","mergeNote" FROM "FixRun"`)).rows,
    ).toEqual([{ id: "run1", state: "queued", mergeNote: null }])
    await pg.close()
  })
})
