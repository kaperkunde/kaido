import { PGlite } from "@electric-sql/pglite"
import { vector } from "@electric-sql/pglite-pgvector"
import { PrismaPGlite } from "pglite-prisma-adapter"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { tick } from "@/lib/core/fix/tick"
import { issueStates } from "@/lib/core/state/read"
import type { Db } from "@/lib/db"
import { PrismaClient } from "@/lib/generated/prisma/client"
import { migrationSql } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"

// One state and one owner, on an install that has issues of every old status.

const ADD = "20261229000200_one_state"

const BASE = `
  INSERT INTO "User" ("id","name","email","emailVerified","createdAt","updatedAt")
    VALUES ('sam','Sam','sam@example.com',true,now(),now());
  INSERT INTO "Organization" ("id","slug","name") VALUES ('org1','acme','Acme');
  INSERT INTO "App" ("id","orgId","slug","name")
    VALUES ('app1','org1','shop','Shop'), ('app2','org1','kit','Kit');
  INSERT INTO "ForgeConnection" ("id","orgId","provider","label")
    VALUES ('con1','org1','github','acme');
  INSERT INTO "Repo" ("id","orgId","connectionId","fullName","fixingEnabled")
    VALUES ('repo1','org1','con1','acme/shop',true),
           ('repo2','org1','con1','acme/kit',true);
  INSERT INTO "AppRepo" ("appId","repoId")
    VALUES ('app1','repo1'), ('app2','repo2');
`

const ASK = `'{"summary":"It is broken.","question":"Fix this?","recommended":{"action":"fix"},"options":[]}'::jsonb`

let number = 0
const issue = (id: string, status: string, more: Record<string, string> = {}) =>
  `INSERT INTO "Issue" ("id","orgId","appId","number","status","lastReportAt","createdAt"${Object.keys(
    more,
  )
    .map((key) => `,"${key}"`)
    .join("")})
   VALUES ('${id}','org1','app1',${++number},'${status}',now(),now() - interval '9 days'${Object.values(
     more,
   )
     .map((value) => `,${value}`)
     .join("")});`

const run = (
  id: string,
  state: string,
  { repo = "repo1", started = true, more = {} as Record<string, string> } = {},
) =>
  `INSERT INTO "FixRun" ("id","orgId","number","issueId","repoId","state",
     "strategy","baseBranch","createdAt","startedAt","updatedAt"${Object.keys(
       more,
     )
       .map((key) => `,"${key}"`)
       .join("")})
   VALUES ('run-${id}-${++number}','org1',${number},'${id}','${repo}','${state}',
     'pr','main',now() - interval '5 days',${started ? "now() - interval '5 days'" : "NULL"},
     now() - interval '4 days'${Object.values(more)
       .map((value) => `,${value}`)
       .join("")});`

const activity = (id: string, body: string, days: number) =>
  `INSERT INTO "ActivityEntry" ("id","issueId","type","body","createdAt")
   VALUES ('act-${id}-${++number}','${id}','status','${body}',now() - interval '${days} days');`

const verdict = (
  id: string,
  kind: string,
  state: string,
  { by = false, waitsFor = "", days = 3, ask = "NULL" } = {},
) =>
  `INSERT INTO "Verdict" ("id","issueId","source","kind","state","decidedById",
     "waitsForId","ask","createdAt")
   VALUES ('ver-${id}-${++number}','${id}','${by ? "human" : "ai"}','${kind}',
     '${state}',${by ? "'sam'" : "NULL"},${waitsFor ? `'${waitsFor}'` : "NULL"},
     ${ask},now() - interval '${days} days');`

/** What each row was, and what it says now. */
const ROWS: [id: string, sql: string[], state: string][] = [
  ["new", [issue("new", "new")], "triage no_model triage"],
  [
    "open-read",
    [
      issue("open-read", "open", {
        lastReviewedAt: "now() - interval '1 day'",
      }),
      verdict("open-read", "hold", "executed"),
    ],
    "triage no_model triage",
  ],
  [
    "asked",
    [
      issue("asked", "waiting_review"),
      verdict("asked", "human_review", "awaiting_review", { ask: ASK }),
    ],
    "needs_you question triage",
  ],
  [
    "app",
    [issue("app", "waiting_review", { appUndecided: "true" })],
    "needs_you app triage",
  ],
  [
    "reporter",
    [
      issue("reporter", "waiting_reporter"),
      verdict("reporter", "ask", "executed"),
    ],
    "waiting reporter triage",
  ],
  [
    "held",
    [issue("held", "open"), verdict("held", "hold", "executed", { by: true })],
    "on_hold held triage",
  ],
  [
    "held-with-fixer",
    [
      issue("held-with-fixer", "open"),
      run("held-with-fixer", "cancelled"),
      verdict("held-with-fixer", "hold", "executed", { by: true }),
    ],
    "on_hold held fixer",
  ],
  [
    "held-then-fixed",
    [
      issue("held-then-fixed", "fix_running"),
      verdict("held-then-fixed", "hold", "executed", { by: true, days: 8 }),
      run("held-then-fixed", "session_running"),
    ],
    "fixing working fixer",
  ],
  [
    "waits",
    [
      issue("waits", "open"),
      verdict("waits", "hold", "executed", { by: true, waitsFor: "new" }),
    ],
    "waiting issue triage",
  ],
  [
    "queued",
    [
      issue("queued", "fix_running"),
      run("queued", "queued", { started: false }),
    ],
    "fixing in_line triage",
  ],
  [
    "working",
    [issue("working", "fix_running"), run("working", "session_running")],
    "fixing working fixer",
  ],
  [
    "handed-over",
    [issue("handed-over", "open"), run("handed-over", "pr_for_human")],
    "needs_you merge fixer",
  ],
  [
    "pr-open",
    [issue("pr-open", "fix_running"), run("pr-open", "pr_open")],
    "needs_you merge fixer",
  ],
  [
    "failed",
    [issue("failed", "open"), run("failed", "failed")],
    "needs_you failed fixer",
  ],
  [
    "stopped",
    [issue("stopped", "open"), run("stopped", "cancelled")],
    "needs_you stopped fixer",
  ],
  [
    "branch",
    [issue("branch", "open"), run("branch", "branch_only")],
    "needs_you no_pull_request fixer",
  ],
  [
    "fixer-asked",
    [
      issue("fixer-asked", "waiting_review"),
      run("fixer-asked", "paused", {
        more: { abandonReason: "'needs_person'" },
      }),
      verdict("fixer-asked", "human_review", "awaiting_review", { ask: ASK }),
    ],
    "needs_you question fixer",
  ],
  [
    "moved-app",
    [
      issue("moved-app", "waiting_review"),
      // From before it moved to this app.
      run("moved-app", "cancelled", { repo: "repo2" }),
      verdict("moved-app", "human_review", "awaiting_review", { ask: ASK }),
    ],
    "needs_you question triage",
  ],
  [
    "moved-app-open",
    [
      issue("moved-app-open", "open"),
      run("moved-app-open", "cancelled", { repo: "repo2" }),
      activity("moved-app-open", "Sam moved this from Kit to Shop", 2),
    ],
    "triage no_model triage",
  ],
  [
    "reopened",
    [
      issue("reopened", "open"),
      run("reopened", "failed"),
      activity("reopened", "Reopened", 3),
      activity("reopened", "Reopened on GitHub", 2),
      activity("reopened", "Resumed", 1),
    ],
    "needs_you failed fixer",
  ],
  [
    "only-tested",
    [
      issue("only-tested", "open", { lastReviewedAt: "now()" }),
      run("only-tested", "reproduced", { more: { reproduceOnly: "true" } }),
    ],
    "triage no_model triage",
  ],
  [
    "closed",
    [
      issue("closed", "closed", { closeReason: "'fixed'", closedAt: "now()" }),
      run("closed", "merged"),
    ],
    "done fixed fixer",
  ],
]

let pg: PGlite
let db: Db

beforeAll(async () => {
  pg = await PGlite.create({ extensions: { vector } })
  const all = await migrationSql()
  const at = all.findIndex((m) => m.name === ADD)
  expect(at).toBeGreaterThan(0)
  for (const { sql } of all.slice(0, at)) await pg.exec(sql)
  await pg.exec(BASE)
  for (const [, sql] of ROWS) await pg.exec(sql.join("\n"))
  for (const { sql } of all.slice(at)) await pg.exec(sql)
  db = new PrismaClient({ adapter: new PrismaPGlite(pg) })
})
afterAll(async () => {
  await db.$disconnect()
  await pg.close()
})
beforeEach(() => {
  resetOverrides()
  useFakes()
})

const said = async (now = new Date()) =>
  Object.fromEntries(
    [...(await issueStates(db, "org1", {}, now))].map(
      ([id, { state, reason, owner }]) => [id, `${state} ${reason} ${owner}`],
    ),
  )

describe("issues from before there was one state", () => {
  it("land in the right one", async () => {
    expect(await said()).toEqual(
      Object.fromEntries(ROWS.map(([id, , state]) => [id, state])),
    )
  })

  it("keep who holds them, and since when the fixer has them", async () => {
    const rows = await db.issue.findMany({
      where: { OR: [{ heldAt: { not: null } }, { fixerSince: { not: null } }] },
      orderBy: { number: "asc" },
      select: { id: true, heldByName: true, heldById: true },
    })
    expect(rows.filter((row) => row.heldById)).toEqual([
      { id: "held", heldByName: "Sam", heldById: "sam" },
      { id: "held-with-fixer", heldByName: "Sam", heldById: "sam" },
    ])
  })

  it("know when they were opened again or moved", async () => {
    const rows = await db.issue.findMany({
      where: { openedAt: { not: null } },
      orderBy: { number: "asc" },
      select: { id: true, openedAt: true },
    })
    const daysAgo = (at: Date | null) =>
      Math.round((Date.now() - +at!) / (24 * 60 * 60_000))
    expect(rows.map(({ id, openedAt }) => [id, daysAgo(openedAt)])).toEqual([
      ["moved-app-open", 2],
      ["reopened", 2],
    ])
  })

  it("keep every status that the version before reads", async () => {
    const { rows } = await pg.query<{ id: string }>(
      `SELECT "id" FROM "Issue" WHERE "status" NOT IN
        ('new','open','waiting_review','waiting_reporter','fix_running','closed')`,
    )
    expect(rows).toEqual([])
    // A pull request that a person merges: that version calls it a fix too.
    expect(
      await db.issue.findUnique({ where: { id: "handed-over" } }),
    ).toMatchObject({ status: "fix_running" })
  })

  it("ask whether to try again, once the next tick was there", async () => {
    const now = new Date(Date.now() + 10 * 60_000)
    await tick(db, now)
    for (const id of ["failed", "stopped", "branch"]) {
      expect(
        await db.issue.findUnique({
          where: { id },
          include: { verdicts: { orderBy: { createdAt: "desc" }, take: 1 } },
        }),
      ).toMatchObject({
        status: "waiting_review",
        verdicts: [{ ask: { question: "Try again?" } }],
      })
    }
    const after = await said(now)
    expect(after["held-with-fixer"]).toBe("on_hold held fixer")
    expect(after["handed-over"]).toMatch(/^needs_you/)
  })
})
