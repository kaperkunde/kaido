import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "@/test/db"

// Trusted requesters, on an install that already has data.

const ADD = "20261222000900_trusted_requesters"

const OLD_DATA = `
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "App" ("id","orgId","slug","name") VALUES ('app1','org1','aj','AJ');
  INSERT INTO "ForgeConnection" ("id","orgId","provider","label")
    VALUES ('con1','org1','github','acme');
  INSERT INTO "Repo" ("id","orgId","connectionId","fullName")
    VALUES ('repo1','org1','con1','acme/AJ');
  INSERT INTO "Issue" ("id","orgId","appId","number","lastReportAt")
    VALUES ('iss1','org1','app1',1,now());
  INSERT INTO "Reporter" ("id","appId","externalId","forgeLogin","trust")
    VALUES ('rep1','app1','forge:sam','sam','forge_account');
  INSERT INTO "Report" ("id","appId","issueId","reporterId","channel","trust","text")
    VALUES ('r1','app1','iss1','rep1','forge','forge_account','Broken');
  INSERT INTO "Verdict" ("id","issueId","source","kind","repoId")
    VALUES ('ver1','iss1','ai','fix','repo1');
  INSERT INTO "FixRun" ("id","orgId","number","issueId","repoId","verdictId",
      "strategy","baseBranch","updatedAt")
    VALUES ('run1','org1',1,'iss1','repo1','ver1','pr','main',now());
`

describe("adding trusted requesters to existing rows", () => {
  it("keeps them, and trusts none of them", async () => {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((m) => m.name === ADD)
    expect(at).toBe(all.length - 1)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(OLD_DATA)
    await pg.exec(all[at]!.sql)

    const rows = async (sql: string) => (await pg.query(sql)).rows
    expect(
      await rows(
        `SELECT "text","channel","authorId","vouchedHash","adminId" FROM "Report"`,
      ),
    ).toEqual([
      {
        text: "Broken",
        channel: "forge",
        authorId: null,
        vouchedHash: null,
        adminId: null,
      },
    ])
    expect(await rows(`SELECT "trustedName" FROM "Verdict"`)).toEqual([
      { trustedName: null },
    ])
    expect(
      await rows(`SELECT "trustedPerson","trustedReportIds" FROM "FixRun"`),
    ).toEqual([{ trustedPerson: null, trustedReportIds: [] }])
    expect(await rows(`SELECT * FROM "TrustedRequester"`)).toEqual([])
    await pg.close()
  })
})
