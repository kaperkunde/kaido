import { fail, ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"
import { handleForgeWebhook } from "@/lib/core/forge/webhook"
import { signBody } from "@/lib/core/security/hmac"
import { createTestDb, type TestDb } from "@/test/db"
import { makeGithubApp, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { tick } from "./read"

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
    await tick(test.db, at(12))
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

  it("reads again at the next pass after a webhook", async () => {
    const repo = await makeRepo(test.db)
    await tick(test.db, start)
    const rawBody = JSON.stringify({
      action: "synchronize",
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
      pull_request: { number: 1 },
    })
    await handleForgeWebhook(test.db, {
      provider: "github",
      rawBody,
      headers: new Headers({
        "x-github-event": "pull_request",
        "x-github-delivery": `d-${repo.id}`,
        "x-hub-signature-256": signBody("test-secret", rawBody),
      }),
      now: at(1),
    })
    await tick(test.db, at(2))
    expect(reads()).toHaveLength(2)
  })
})
