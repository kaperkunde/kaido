import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { FINDING } from "@/lib/strings/findings"
import { migrationSql } from "@/test/db"

// Cards from before the reviewer's notes were kept off them.

const SHORTER = "20261227000800_shorter_cards"

const ask = (why: string) =>
  JSON.stringify({
    summary: "Exports are slow.",
    question: "May the fixer work on this?",
    why,
    recommended: { action: "fix" },
    options: [],
  })

const OLD_DATA = `
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "App" ("id","orgId","slug","name")
    VALUES ('app1','org1','web','Web');
  INSERT INTO "Issue" ("id","orgId","appId","number","updatedAt")
    VALUES ('issue1','org1','app1',1,now());
  INSERT INTO "Verdict" ("id","issueId","source","kind","state","ask") VALUES
    ('a-filed','issue1','ai','human_review','awaiting_review',
      '${ask(`${FINDING.approval} The report is clear.`)}'),
    ('b-other','issue1','ai','human_review','awaiting_review',
      '${ask("It needs a look.")}'),
    ('c-over','issue1','ai','human_review','replaced',
      '${ask(FINDING.approval)}'),
    ('d-none','issue1','ai','human_review','awaiting_review',NULL);
`

describe("shorter cards", () => {
  it("takes the notes off what waits, and nothing else", async () => {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((m) => m.name === SHORTER)
    expect(at).toBeGreaterThan(0)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(OLD_DATA)
    await pg.exec(all[at]!.sql)
    const { rows } = await pg.query(
      `SELECT "id", "ask" ->> 'why' AS "why", "ask" ->> 'summary' AS "summary"
       FROM "Verdict" ORDER BY "id"`,
    )
    const summary = "Exports are slow."
    expect(rows).toEqual([
      { id: "a-filed", why: null, summary },
      { id: "b-other", why: "It needs a look.", summary },
      { id: "c-over", why: FINDING.approval, summary },
      { id: "d-none", why: null, summary: null },
    ])
    await pg.close()
  })
})
