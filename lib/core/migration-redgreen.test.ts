import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "@/test/db"

// Red/green on an install that already has data: it stays as it was.

const ADD = "20261222001100_red_green"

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

describe("adding red/green to existing rows", () => {
  it("leaves both boxes off and every run a plain fix", async () => {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((m) => m.name === ADD)
    expect(at).toBeGreaterThan(0)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(OLD_DATA)
    await pg.exec(all[at]!.sql)

    const rows = async (sql: string) => (await pg.query(sql)).rows
    expect(
      await rows(`SELECT "redGreen","onlyReproduced" FROM "Repo"`),
    ).toEqual([{ redGreen: false, onlyReproduced: false }])
    expect(await rows(`SELECT "testable" FROM "Issue"`)).toEqual([
      { testable: false },
    ])
    expect(
      await rows(
        `SELECT "state","step","reproduceOnly","testBranch","testResult" FROM "FixRun"`,
      ),
    ).toEqual([
      {
        state: "queued",
        step: "fix",
        reproduceOnly: false,
        testBranch: null,
        testResult: null,
      },
    ])
    await pg.close()
  })
})
