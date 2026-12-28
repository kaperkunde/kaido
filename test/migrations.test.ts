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

/** Made before this looked for it, and run by then. */
const KNOWN = [["20261228000900_companion_changes", "FindingHold.no_repo"]]

type Breaks = {
  /** Tables, as "Table", columns, as "Table.column", and renamed values. */
  gone: string[]
  /**
   * What the release before can still use, but maybe not with new rows or its
   * own: "Type.value" that is added, "Table.column" of another type or that no
   * longer takes null.
   */
  changed: string[]
}

function breaksIn(migration: string): Breaks {
  // Each text as its place in this list, so that nothing in it is read as SQL.
  const texts: string[] = []
  const code = migration.replace(
    /--.*|\/\*[\s\S]*?\*\/|'((?:[^']|'')*)'/g,
    (_, text?: string) =>
      text === undefined ? " " : `'${texts.push(text) - 1}'`,
  )
  const gone: string[] = []
  const changed: string[] = []
  for (const statement of code.split(";")) {
    const tables =
      /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]+)/i.exec(statement)?.[1] ??
      ""
    gone.push(
      ...[...tables.matchAll(new RegExp(NAME, "g"))]
        .map(([name]) => last(name))
        .filter((name) => !/^(?:cascade|restrict)$/i.test(name)),
    )

    const value = new RegExp(
      String.raw`\bALTER\s+TYPE\s+(${NAME})\s+(ADD|RENAME)\s+VALUE\s+(?:IF\s+NOT\s+EXISTS\s+)?'(\d+)'`,
      "i",
    ).exec(statement)
    if (value) {
      const [, type, how, at] = value
      const into = how!.toUpperCase() === "ADD" ? changed : gone
      into.push(`${last(type!)}.${texts[Number(at)]}`)
    }

    const altered = new RegExp(
      String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${NAME})([\s\S]*)`,
      "i",
    ).exec(statement)
    if (!altered) continue
    const table = last(altered[1]!)
    const columns = (pattern: string) =>
      [...altered[2]!.matchAll(new RegExp(pattern, "gi"))].map(
        ([, column]) => `${table}.${last(column!)}`,
      )
    if (/\bRENAME\s+TO\b/i.test(altered[2]!)) gone.push(table)
    gone.push(
      ...columns(
        String.raw`\b(?:DROP|RENAME)\s+(?!(?:CONSTRAINT|DEFAULT|NOT|EXPRESSION|IDENTITY|TO)\b)(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${NAME})`,
      ),
    )
    changed.push(
      ...columns(
        String.raw`\bALTER\s+(?:COLUMN\s+)?(${NAME})\s+(?:(?:SET\s+DATA\s+)?TYPE|SET\s+NOT\s+NULL)\b`,
      ),
    )
  }
  return { gone, changed }
}

/** What may break the release before, without a line that says why it does not. */
function unsaid(migration: string): string[] {
  const unused = [
    ...migration.matchAll(/^-- Unused by the release before: (.+)$/gm),
  ]
    .flatMap(([, names]) => names!.split(","))
    .map((name) => name.trim())
  // One a line, with the reason.
  const safe = [
    ...migration.matchAll(/^-- Safe for the release before: ([^:]+): *\S/gm),
  ].map(([, name]) => name!.trim())
  const { gone, changed } = breaksIn(migration)
  return [
    ...gone.filter((name) => !unused.includes(name)),
    ...changed.filter((name) => !safe.includes(name)),
  ]
}

describe("a migration", () => {
  it("changes nothing that the release before may use", async () => {
    const found = (await migrationSql())
      .filter(({ name }) => name >= SINCE)
      .flatMap(({ name, sql }) => unsaid(sql).map((what) => [name, what]))
    expect(found).toEqual(KNOWN)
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
    [`ALTER TYPE "A" ADD VALUE 'b';`, ["A.b"]],
    [
      `alter type public."A" add value if not exists 'b c' before 'd';`,
      ["A.b c"],
    ],
    [`ALTER TYPE "A" RENAME VALUE 'b' TO 'c';`, ["A.b"]],
    [
      `-- Safe for the release before: A.b: nothing writes it yet\nALTER TYPE "A" ADD VALUE 'b';\nALTER TYPE "A" ADD VALUE 'c';`,
      ["A.c"],
    ],
    // Without a reason, or as if it were taken away.
    [
      `-- Safe for the release before: A.b\n-- Unused by the release before: A.b\nALTER TYPE "A" ADD VALUE 'b';`,
      ["A.b"],
    ],
    ['ALTER TABLE "A" ALTER COLUMN "b" TYPE BIGINT;', ["A.b"]],
    [
      'alter table "A"\n  alter b set data type text using b::text,\n  ALTER COLUMN "c" SET NOT NULL;',
      ["A.b", "A.c"],
    ],
    [
      '-- Safe for the release before: A.b: it always fills it in\nALTER TABLE "A" ALTER COLUMN "b" SET NOT NULL;',
      [],
    ],
    [
      `ALTER TABLE "A" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'ALTER b TYPE', ALTER COLUMN "c" SET DEFAULT 1;\nCREATE TYPE "B" AS ENUM ('a');`,
      [],
    ],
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
