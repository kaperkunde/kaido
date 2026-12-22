import { createJobRunner } from "@kaperkunde/jobs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"

import { kaidoJobs } from "./jobs"

// Proof (b): the job queue's SQL transport over Prisma transactions.

describe("the job queue over Prisma", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())

  it("keeps one pending job per repo, claims, heartbeats, finishes", async () => {
    const jobs = kaidoJobs(test.db)
    await jobs.enqueue({ scope: "repo_1", reason: "first", payload: { n: 1 } })
    await jobs.enqueue({ scope: "repo_1", reason: "second" })
    const pending = await test.db.$queryRaw<{ reason: string }[]>`
      SELECT reason FROM queue.jobs WHERE status = 'pending'`
    expect(pending).toEqual([{ reason: "second" }])

    const claimed = await jobs.claim(120)
    expect(claimed).toMatchObject({
      scope: "repo_1",
      status: "running",
      payload: { n: 1 },
    })
    // The scope is held: nothing else of it can be claimed.
    await jobs.enqueue({ scope: "repo_1", reason: "third" })
    expect(await jobs.claim(120)).toBeUndefined()

    expect(await jobs.heartbeat(claimed!.id, 120)).toBeTruthy()
    expect(
      await jobs.finish(claimed!.id, {
        status: "done",
        wrote: true,
        outcome: "ok",
      }),
    ).toBeTruthy()
    expect((await jobs.claim(120))?.reason).toBe("third")
  })

  it("runs a runner's tick: reclaim, sweep, drain, with delays", async () => {
    const jobs = kaidoJobs(test.db)
    const seen: string[] = []
    const runner = createJobRunner({
      jobs,
      handler: async (job) => {
        seen.push(job.scope)
        return { status: "done", wrote: false, outcome: "seen" }
      },
    })
    await jobs.enqueue({ scope: "repo_2", reason: "now" })
    await jobs.enqueue({ scope: "repo_3", reason: "later", delaySeconds: 600 })
    await runner.tick()
    expect(seen).toEqual(["repo_2"])
  })
})
