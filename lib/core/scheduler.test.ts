import { startScheduler, stopScheduler } from "@kaperkunde/next-kit/scheduler"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { Db } from "@/lib/db"

import { tickJobs } from "./scheduler"

const ran = vi.hoisted(() => ({ review: 0, fix: 0, free: () => {} }))

vi.mock("@/lib/core/fix/tick", () => ({
  tick: () => {
    ran.fix++
    return new Promise<string>((resolve) => {
      ran.free = () => resolve("idle")
    })
  },
}))
vi.mock("@/lib/core/review/tick", () => ({
  tick: () => {
    ran.review++
    return Promise.resolve("idle")
  },
}))
const idle = vi.hoisted(() => () => ({ tick: () => Promise.resolve("idle") }))
vi.mock("@/lib/core/admin-mail/tick", idle)
vi.mock("@/lib/core/forge/tick", idle)
vi.mock("@/lib/core/main/read", idle)
vi.mock("@/lib/core/model/look", idle)
vi.mock("@/lib/core/notify/tick", idle)
vi.mock("@/lib/core/outages/raise", idle)
vi.mock("@/lib/core/pulls/opinion-tick", idle)
vi.mock("@/lib/core/pulls/read", idle)
vi.mock("@/lib/core/review/card", idle)

/** node-cron as far as it matters here: a job at work misses its next turn. */
function fakeCron() {
  const tasks: { busy: boolean; run: () => Promise<void> }[] = []
  return {
    minute() {
      for (const task of tasks) {
        if (task.busy) continue
        task.busy = true
        void task.run().finally(() => (task.busy = false))
      }
      return new Promise((resolve) => setTimeout(resolve, 5))
    },
    schedule(_cron: string, run: () => Promise<void>) {
      tasks.push({ busy: false, run })
      return { on() {}, destroy() {} }
    },
  }
}

describe("the minute's work", () => {
  afterEach(() => stopScheduler())

  it("looks for new issues every minute, however long the fixer takes", async () => {
    const db = {
      jobRun: { deleteMany: () => Promise.resolve({ count: 0 }) },
    } as unknown as Db
    const store = {
      claim: (name: string) => Promise.resolve(name),
      finish: () => Promise.resolve(),
    }
    const cron = fakeCron()
    startScheduler(
      tickJobs(db),
      store,
      cron as unknown as Parameters<typeof startScheduler>[2],
    )
    await cron.minute()
    await cron.minute()
    await cron.minute()
    expect(ran).toMatchObject({ review: 3, fix: 1 })

    ran.free()
    await cron.minute()
    await cron.minute()
    expect(ran.fix).toBe(2)
    ran.free()
  })
})
