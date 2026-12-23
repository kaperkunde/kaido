import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "@/test/db"

// Comments, severity and abandoning, on an install that already has data.

const ADD = "20261222001000_comments_severity_abandon"

const OLD_DATA = `
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "App" ("id","orgId","slug","name") VALUES ('app1','org1','aj','AJ');
  INSERT INTO "ForgeConnection" ("id","orgId","provider","label")
    VALUES ('con1','org1','github','acme');
  INSERT INTO "Repo" ("id","orgId","connectionId","fullName")
    VALUES ('repo1','org1','con1','acme/AJ');
  INSERT INTO "Issue" ("id","orgId","appId","number","lastReportAt")
    VALUES ('iss1','org1','app1',1,now());
  INSERT INTO "Verdict" ("id","issueId","source","kind","repoId","reasoning")
    VALUES ('ver1','iss1','ai','fix','repo1','Clear enough');
  INSERT INTO "ActivityEntry" ("id","issueId","type","body")
    VALUES ('act1','iss1','note','Look at this');
  INSERT INTO "FixRun" ("id","orgId","number","issueId","repoId","verdictId",
      "strategy","baseBranch","state","updatedAt")
    VALUES ('run1','org1',1,'iss1','repo1','ver1','pr','main','failed',now());
`

describe("adding comments, severity and abandoning to existing rows", () => {
  it("keeps them, with nothing rated, sent or abandoned", async () => {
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
        `SELECT "kind","severity","kindByHand","severityByHand" FROM "Issue"`,
      ),
    ).toEqual([
      { kind: null, severity: null, kindByHand: false, severityByHand: false },
    ])
    expect(await rows(`SELECT "body","type" FROM "ActivityEntry"`)).toEqual([
      { body: "Look at this", type: "note" },
    ])
    expect(await rows(`SELECT "reasoning","fixerNote" FROM "Verdict"`)).toEqual(
      [{ reasoning: "Clear enough", fixerNote: null }],
    )
    expect(await rows(`SELECT "state","abandonReason" FROM "FixRun"`)).toEqual([
      { state: "failed", abandonReason: null },
    ])
    expect(await rows(`SELECT * FROM "FixerDelivery"`)).toEqual([])
    await pg.close()
  })
})
