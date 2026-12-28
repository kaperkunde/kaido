import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createTestDb, migrationSql, type TestDb } from "@/test/db"
import { makeApp, makeRepo } from "@/test/factories"

// Merges that stopped because their checks were not done in time are asked for
// again. The change has no schema of its own, so it runs on the newest one.

const CHANGE = "20261228000300_late_merges"
const LATE = "Not merged. The checks did not finish in time."

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

describe("merges that stopped on the time their checks took", () => {
  it("are asked for again where nothing was decided since", async () => {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, { appId: app.id })
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 27, 10, minute))
    const add = (id: string, prNumber: number, minute: number, extra = {}) =>
      test.db.pullRun.create({
        data: {
          id,
          orgId: repo.orgId,
          repoId: repo.id,
          prNumber,
          title: "A change",
          headRef: `topic-${prNumber}`,
          baseRef: "main",
          trigger: "merge",
          startSha: "a",
          headSha: "a",
          state: "stopped",
          merge: true,
          mergeBy: "Kim",
          outcome: LATE,
          createdAt: at(minute),
          finishedAt: at(minute + 1),
          ...extra,
        },
      })
    await add("late", 1, 5)
    await add("before", 1, 0)
    await add("older", 2, 0)
    await add("since", 2, 5, { outcome: "Not merged. Checks still fail." })
    await add("cancelled", 3, 0, { state: "cancelled" })
    await add("unasked", 4, 0, {
      merge: false,
      mergeBy: null,
      outcome: "The checks did not finish in time.",
    })
    await add("other", 5, 0, { outcome: "Not merged. A person looks." })

    const { sql } = (await migrationSql()).find((m) => m.name === CHANGE)!
    await test.pg.exec(sql)

    const rows = await test.db.pullRun.findMany({ orderBy: { id: "asc" } })
    expect(rows.filter((row) => row.state === "checking")).toMatchObject([
      {
        id: "late",
        activeKey: `${repo.id}#1`,
        blockedOn: "The checks did not finish in time.",
        stuck: { code: "late" },
        outcome: null,
        finishedAt: null,
        merge: true,
        mergeBy: "Kim",
        headSha: "a",
      },
    ])
    expect(rows.filter((row) => row.activeKey)).toHaveLength(1)
  })
})
