import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { describe, expect, it } from "vitest"

import { migrationSql } from "./db"

// The version before still runs while a new one migrates and starts, and may be
// gone back to. ARCHITECTURE.md, "Database".

/** Those before it were made without the rule. */
const SINCE = "20261228000800"

const NAME = String.raw`(?:"[^"]+"|\w+)(?:\s*\.\s*(?:"[^"]+"|\w+))*`
const last = (name: string) =>
  /(?:"([^"]+)"|(\w+))$/.exec(name)!.slice(1).find(Boolean)!

/** The tables, as "Table", and columns, as "Table.column", that it takes away. */
function takenAway(migration: string): string[] {
  const code = migration.replace(
    /--.*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g,
    (part) => (part.startsWith("'") ? "''" : " "),
  )
  return code.split(";").flatMap((statement) => {
    const tables =
      /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]+)/i.exec(statement)?.[1] ??
      ""
    const altered = new RegExp(
      String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${NAME})([\s\S]*)`,
      "i",
    ).exec(statement)
    const found = [...tables.matchAll(new RegExp(NAME, "g"))]
      .map(([name]) => last(name))
      .filter((name) => !/^(?:cascade|restrict)$/i.test(name))
    if (!altered) return found
    const table = last(altered[1]!)
    const columns = new RegExp(
      String.raw`\b(?:DROP|RENAME)\s+(?!(?:CONSTRAINT|DEFAULT|NOT|EXPRESSION|IDENTITY|TO)\b)(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${NAME})`,
      "gi",
    )
    return [
      ...found,
      ...(/\bRENAME\s+TO\b/i.test(altered[2]!) ? [table] : []),
      ...[...altered[2]!.matchAll(columns)].map(
        ([, column]) => `${table}.${last(column!)}`,
      ),
    ]
  })
}

/** What it takes away without saying that the release before did not use it. */
function unsaid(migration: string): string[] {
  const said = [
    ...migration.matchAll(/^-- Unused by the release before: (.+)$/gm),
  ]
    .flatMap(([, names]) => names!.split(","))
    .map((name) => name.trim())
  return takenAway(migration).filter((name) => !said.includes(name))
}

describe("a migration", () => {
  it("takes nothing away that the release before may use", async () => {
    const found = (await migrationSql())
      .filter(({ name }) => name >= SINCE)
      .flatMap(({ name, sql }) => unsaid(sql).map((what) => [name, what]))
    expect(found).toEqual([])
  })

  it.each<[string, string[]]>([
    ['ALTER TABLE "A" DROP COLUMN "b";', ["A.b"]],
    ['alter table only "public"."A"\n  drop if exists b cascade;', ["A.b"]],
    [
      'ALTER TABLE "A" ADD COLUMN "c" INT,\nDROP COLUMN "b", DROP "d";',
      ["A.b", "A.d"],
    ],
    ['ALTER TABLE "A" RENAME COLUMN "b" TO "c";', ["A.b"]],
    ['ALTER TABLE "A" RENAME "b" TO "c";', ["A.b"]],
    ['ALTER TABLE "A" RENAME TO "B";', ["A"]],
    ['DROP TABLE IF EXISTS "A", "B" CASCADE;', ["A", "B"]],
    ['DO $$ BEGIN ALTER TABLE "A" DROP COLUMN "b"; END $$;', ["A.b"]],
    [
      '-- Unused by the release before: A.c\nALTER TABLE "A" DROP COLUMN "b";',
      ["A.b"],
    ],
    [
      '-- Unused by the release before: A.b, B\nALTER TABLE "A" DROP COLUMN "b";\nDROP TABLE "B";',
      [],
    ],
    [
      'ALTER TABLE "A" DROP CONSTRAINT "b", ALTER COLUMN "c" DROP NOT NULL, ALTER "d" DROP DEFAULT;',
      [],
    ],
    ['ALTER TABLE "A" RENAME CONSTRAINT "b" TO "c";\nDROP INDEX "d";', []],
    ['-- ALTER TABLE "A" DROP COLUMN "b";\nSELECT \'DROP TABLE "A";\';', []],
  ])("%s", (sql, names) => {
    expect(unsaid(sql)).toEqual(names)
  })
})

describe("the list of allowed tools from before", () => {
  const COPY = "20261228000800_allowed_tools"
  const row = `SELECT "allowedTools" FROM "App"`

  async function upTo(name: string) {
    const pg = await PGlite.create({ extensions: { vector } })
    const all = await migrationSql()
    const at = all.findIndex((one) => one.name === name)
    for (const { sql } of all.slice(0, at)) await pg.exec(sql)
    await pg.exec(`
      INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
      INSERT INTO "App" ("id","orgId","slug","name","allowedTools")
        VALUES ('app1','org1','aj','AJ','{a/b}');`)
    return { pg, rest: all.slice(at) }
  }

  it("stays for the version that reads it", async () => {
    const { pg, rest } = await upTo(COPY)
    for (const { sql } of rest) await pg.exec(sql)
    expect((await pg.query(row)).rows).toEqual([{ allowedTools: ["a/b"] }])
    await pg.exec(
      `INSERT INTO "App" ("id","orgId","slug","name") VALUES ('app2','org1','b','B')`,
    )
    expect((await pg.query(`${row} WHERE "id" = 'app2'`)).rows).toEqual([
      { allowedTools: [] },
    ])
    await pg.close()
  })

  it("is there again where it was removed", async () => {
    const { pg, rest } = await upTo(COPY)
    for (const { name, sql } of rest) {
      await pg.exec(sql)
      if (name === COPY) {
        await pg.exec(`ALTER TABLE "App" DROP COLUMN IF EXISTS "allowedTools"`)
      }
    }
    expect((await pg.query(row)).rows).toEqual([{ allowedTools: [] }])
    await pg.close()
  })
})
