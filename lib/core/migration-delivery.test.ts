import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "@/test/db"

// Delivery chosen by the rules, on an install that already has data.

const ADD = "20261222000800_fix_delivery"

const OLD_DATA = `
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "App" ("id","orgId","slug","name") VALUES ('app1','org1','aj','AJ');
  INSERT INTO "ForgeConnection" ("id","orgId","provider","label")
    VALUES ('con1','org1','github','acme');
  INSERT INTO "Repo" ("id","orgId","connectionId","fullName","fixingEnabled",
      "strategy","targetBranch")
    VALUES ('repo1','org1','con1','acme/AJ',true,'merge_dev','dev');
  INSERT INTO "Issue" ("id","orgId","appId","number","lastReportAt")
    VALUES ('iss1','org1','app1',1,now());
  INSERT INTO "Verdict" ("id","issueId","source","kind","repoId")
    VALUES ('ver1','iss1','ai','fix','repo1');
  INSERT INTO "FixRun" ("id","orgId","number","issueId","repoId","verdictId",
      "strategy","baseBranch","updatedAt")
    VALUES ('run1','org1',1,'iss1','repo1','ver1','merge_dev','main',now());
`

describe("adding delivery to existing rows", () => {
  it("leaves them as they were, with the box off", async () => {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((m) => m.name === ADD)
    expect(at).toBeGreaterThan(0)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(OLD_DATA)
    await pg.exec(all[at]!.sql)

    const rows = async (sql: string) => (await pg.query(sql)).rows
    expect(
      await rows(
        `SELECT "rulesChooseDelivery","strategy","targetBranch" FROM "Repo"`,
      ),
    ).toEqual([
      {
        rulesChooseDelivery: false,
        strategy: "merge_dev",
        targetBranch: "dev",
      },
    ])
    expect(
      await rows(`SELECT "delivery","deliveryByRules" FROM "Verdict"`),
    ).toEqual([{ delivery: null, deliveryByRules: false }])
    expect(
      await rows(`SELECT "strategy","deliveryByRules" FROM "FixRun"`),
    ).toEqual([{ strategy: "merge_dev", deliveryByRules: false }])
    await pg.close()
  })
})
