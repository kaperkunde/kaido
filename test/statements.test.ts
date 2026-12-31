import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, expect, it } from "vitest"

import { reuseStatements } from "./statements"

let pg: PGlite
/** The letter of each message that reaches PGlite. */
let sent: string[] = []

beforeAll(async () => {
  pg = await PGlite.create()
  const send = pg.execProtocolStream.bind(pg)
  pg.execProtocolStream = (message, options) => {
    sent.push(String.fromCharCode(message[0]!))
    return send(message, options)
  }
  reuseStatements(pg)
  await pg.exec(`CREATE TABLE "T" ("id" INT PRIMARY KEY, "tags" TEXT[])`)
})
afterAll(() => pg.close())

const rows = async (sql: string, params: unknown[] = []) =>
  (await pg.query(sql, params)).rows

it("prepares a query once, and answers for each set of parameters", async () => {
  const add = `INSERT INTO "T" VALUES ($1, $2) RETURNING *`
  expect(await rows(add, [1, ["a", "b"]])).toEqual([
    { id: 1, tags: ["a", "b"] },
  ])
  sent = []
  expect(await rows(add, [2, null])).toEqual([{ id: 2, tags: null }])
  expect(sent.join("")).toBe("BES")
  const find = `SELECT "id" FROM "T" WHERE "id" = $1`
  expect(await rows(find, [2])).toEqual([{ id: 2 }])
  expect(await rows(find, [3])).toEqual([])
  expect(await rows(find, [1])).toEqual([{ id: 1 }])
})

it("goes on after a query that failed", async () => {
  const add = `INSERT INTO "T" VALUES ($1)`
  await pg.query(add, [10])
  await expect(pg.query(add, [10])).rejects.toMatchObject({ code: "23505" })
  await pg.query(add, [11])
  for (let i = 0; i < 2; i++) {
    await expect(pg.query("SELECT nothing")).rejects.toMatchObject({
      code: "42703",
    })
  }
  await expect(
    pg.transaction(async (tx) => {
      await tx.query(add, [12])
      await tx.query(add, [12])
    }),
  ).rejects.toMatchObject({ code: "23505" })
  expect(await rows(`SELECT "id" FROM "T" WHERE "id" > 9`)).toEqual([
    { id: 10 },
    { id: 11 },
  ])
})

it.each(["exec", "query"] as const)(
  "sees a table that %s changed",
  async (how) => {
    const all = `SELECT * FROM "T" WHERE "id" = 1`
    const before = await rows(all)
    await pg[how](`ALTER TABLE "T" ADD COLUMN "${how}" INT DEFAULT 7`)
    expect(await rows(all)).toEqual([{ ...(before[0] as object), [how]: 7 }])
  },
)
