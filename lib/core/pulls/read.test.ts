import { fail, ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"
import { handleForgeWebhook } from "@/lib/core/forge/webhook"
import { signBody } from "@/lib/core/security/hmac"
import { createTestDb, type TestDb } from "@/test/db"
import { makeGithubApp, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { markPullsStale, readStaleSoon, tick } from "./read"

const MINUTE = 60_000
const start = new Date("2026-12-10T12:00:00Z")
const at = (minutes: number) => new Date(start.getTime() + minutes * MINUTE)

export const openPull = (
  number: number,
  extra: Partial<ForgeOpenPullRequest> = {},
): ForgeOpenPullRequest => ({
  number,
  title: `Change ${number}`,
  author: "sam",
  isBot: false,
  draft: false,
  base: "main",
  head: `topic-${number}`,
  ownBranch: true,
  headSha: `head-${number}`,
  headByPerson: true,
  labels: [],
  checks: "passed",
  conflicts: false,
  createdAt: at(-number),
  ...extra,
})

describe("reading open pull requests", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  beforeAll(async () => {
    test = await createTestDb()
    await makeGithubApp(test.db)
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    await test.db.repo.deleteMany()
  })

  const reads = () =>
    fakes.forge.calls.filter((call) => call.method === "listOpenPullRequests")
  const snapshot = (repoId: string) =>
    test.db.pullRequestSnapshot.findUniqueOrThrow({ where: { repoId } })
  const list = (...numbers: number[]) =>
    ok({
      pullRequests: numbers.map((n) => openPull(n)),
      truncated: false,
      defaultBranch: null,
    })

  it("stores what each connected repository has open", async () => {
    const repo = await makeRepo(test.db)
    fakes.forge.listOpenPullRequests = async () => list(1, 2)
    await tick(test.db, start)
    const row = await snapshot(repo.id)
    expect(row).toMatchObject({
      readAt: start,
      error: null,
      truncated: false,
    })
    expect(row.items).toMatchObject([{ number: 1 }, { number: 2 }])
  })

  it("keeps a draft's description where it could not be read again", async () => {
    const repo = await makeRepo(test.db)
    const reads: (string | undefined)[] = ["Blocked by #2.", undefined, ""]
    const kept: unknown[] = []
    for (const [index, body] of reads.entries()) {
      fakes.forge.listOpenPullRequests = async () =>
        ok({
          pullRequests: [
            openPull(1, {
              draft: true,
              ...(body === undefined ? {} : { body }),
            }),
          ],
          truncated: false,
          defaultBranch: null,
        })
      await tick(test.db, at(index * 6))
      const { items } = await snapshot(repo.id)
      kept.push((items as { description: unknown }[])[0]!.description)
    }
    expect(kept).toEqual(["Blocked by #2.", "Blocked by #2.", ""])
  })

  it("waits before reading again, less while something is unfinished", async () => {
    await makeRepo(test.db)
    await tick(test.db, start)
    await tick(test.db, at(4))
    expect(reads()).toHaveLength(1)
    await tick(test.db, at(5))
    expect(reads()).toHaveLength(2)

    fakes.forge.listOpenPullRequests = async (repo) => {
      fakes.forge.calls.push({
        method: "listOpenPullRequests",
        repo,
        args: [],
      })
      return ok({
        pullRequests: [openPull(1, { checks: "running" })],
        truncated: false,
        defaultBranch: null,
      })
    }
    await tick(test.db, at(10))
    await tick(test.db, at(11))
    expect(reads()).toHaveLength(4)
  })

  it("keeps what it knew when the forge refuses, and backs off", async () => {
    const repo = await makeRepo(test.db)
    fakes.forge.listOpenPullRequests = async () => list(1)
    await tick(test.db, start)
    let asked = 0
    fakes.forge.listOpenPullRequests = async () => {
      asked++
      return fail("RATE_LIMITED", "GitHub is rate limiting. Try again later.")
    }
    await tick(test.db, at(5))
    expect(await snapshot(repo.id)).toMatchObject({
      readAt: start,
      triedAt: at(5),
      error: "GitHub is rate limiting. Try again later.",
      items: [{ number: 1 }],
    })
    await tick(test.db, at(9))
    expect(asked).toBe(1)
    await tick(test.db, at(15))
    expect(asked).toBe(2)
  })

  it("reads the others when one repository fails or throws", async () => {
    const [bad, good] = [await makeRepo(test.db), await makeRepo(test.db)]
    fakes.forge.listOpenPullRequests = async (name) => {
      if (name === bad.fullName) throw new TypeError("secret words")
      return list(3)
    }
    await tick(test.db, start)
    expect((await snapshot(good.id)).items).toMatchObject([{ number: 3 }])
    const row = await snapshot(bad.id)
    expect(row.readAt).toBeNull()
    expect(row.error).toEqual(expect.any(String))
    expect(row.error).not.toContain("secret")
  })

  it("reads a dozen repositories in one pass", async () => {
    for (let i = 0; i < 12; i++) await makeRepo(test.db)
    await tick(test.db, start)
    expect(reads()).toHaveLength(12)
  })

  it("does not read one repository twice at once", async () => {
    await makeRepo(test.db)
    await Promise.all([tick(test.db, start), tick(test.db, start)])
    expect(reads()).toHaveLength(1)
  })

  it("does not hurry for one that only Renovate holds back", async () => {
    await makeRepo(test.db)
    let asked = 0
    fakes.forge.listOpenPullRequests = async () => {
      asked++
      return ok({
        pullRequests: [openPull(1, { checks: "held" })],
        truncated: false,
        defaultBranch: null,
      })
    }
    await tick(test.db, start)
    await tick(test.db, at(4))
    expect(asked).toBe(1)
  })

  it("reads only what a delivery made old, once for a burst", async () => {
    const [told, other] = [await makeRepo(test.db), await makeRepo(test.db)]
    const now = new Date()
    await tick(test.db, new Date(now.getTime() - 1000))
    await markPullsStale(test.db, told.id, now)
    await Promise.all([readStaleSoon(test.db, 0), readStaleSoon(test.db, 0)])
    expect(reads().slice(2)).toMatchObject([{ repo: told.fullName }])
    await readStaleSoon(test.db, 0)
    expect(reads()).toHaveLength(3)
    expect((await snapshot(other.id)).staleAt).toBeNull()
  })

  it("keeps one that Kaido merged for ten minutes", async () => {
    const repo = await makeRepo(test.db)
    fakes.forge.listOpenPullRequests = async () => list(1, 2)
    await tick(test.db, start)
    await test.db.pullRun.create({
      data: {
        orgId: repo.orgId,
        repoId: repo.id,
        prNumber: 1,
        title: "Change 1",
        headRef: "topic-1",
        baseRef: "main",
        startSha: "head-1",
        headSha: "head-1",
        trigger: "merge",
        merge: true,
        state: "merged",
        finishedAt: at(1),
      },
    })
    fakes.forge.listOpenPullRequests = async () => list()
    await tick(test.db, at(5))
    // The other was merged or closed elsewhere: it is simply gone.
    expect((await snapshot(repo.id)).items).toMatchObject([{ number: 1 }])
    await tick(test.db, at(12))
    expect((await snapshot(repo.id)).items).toEqual([])
  })

  it.each([
    ["pull_request", { action: "synchronize", pull_request: { number: 1 } }],
    ["check_suite", { action: "completed" }],
    ["status", { state: "success" }],
  ])(
    "reads again at the next pass after a %s delivery",
    async (event, extra) => {
      const repo = await makeRepo(test.db)
      await tick(test.db, start)
      const rawBody = JSON.stringify({
        installation: {
          id: Number(
            (
              await test.db.forgeConnection.findUniqueOrThrow({
                where: { id: repo.connectionId },
              })
            ).installationId,
          ),
        },
        repository: { full_name: repo.fullName },
        ...extra,
      })
      await handleForgeWebhook(test.db, {
        provider: "github",
        rawBody,
        headers: new Headers({
          "x-github-event": event,
          "x-github-delivery": `d-${repo.id}`,
          "x-hub-signature-256": signBody("test-secret", rawBody),
        }),
        now: at(1),
      })
      await tick(test.db, at(2))
      expect(reads()).toHaveLength(2)
    },
  )
})
