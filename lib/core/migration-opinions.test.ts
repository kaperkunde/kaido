import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "@/test/db"

// Opinions from before Kaido knew that an empty search proves nothing.

const AGAIN = "20261227000700_opinions_again"

const OLD_DATA = `
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "ForgeConnection" ("id","orgId","provider","label")
    VALUES ('con1','org1','github','acme');
  INSERT INTO "Repo" ("id","orgId","connectionId","fullName")
    VALUES ('repo1','org1','con1','acme/AJ');
  INSERT INTO "PullOpinion"
      ("id","repoId","prNumber","headSha","baseRef","verdict","pending","tries")
    VALUES ('close','repo1',1,'a','main','close',false,0),
           ('merge','repo1',2,'a','main','merge',false,0),
           ('fix','repo1',3,'a','main','fix',false,0),
           ('none','repo1',4,'a','main',NULL,false,3);
`

describe("making opinions again", () => {
  it("asks again what said merge or close, a while later", async () => {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((m) => m.name === AGAIN)
    expect(at).toBeGreaterThan(0)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(OLD_DATA)
    await pg.exec(all[at]!.sql)
    const { rows } = await pg.query(
      `SELECT "id","verdict","pending",
         "retryAt" > (now() AT TIME ZONE 'utc') + INTERVAL '5 minutes' AS "later"
       FROM "PullOpinion" ORDER BY "prNumber"`,
    )
    expect(rows).toEqual([
      { id: "close", verdict: "close", pending: true, later: true },
      { id: "merge", verdict: "merge", pending: true, later: true },
      { id: "fix", verdict: "fix", pending: false, later: null },
      { id: "none", verdict: null, pending: false, later: null },
    ])
    await pg.close()
  })
})
