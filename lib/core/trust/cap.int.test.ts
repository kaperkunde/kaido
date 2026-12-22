import { afterAll, describe, expect, it } from "vitest"

import { queueFixRun } from "@/lib/core/fix/queue"
import { getDb } from "@/lib/db"
import { makeApp, makeConnection, makeOrg, makeRepo } from "@/test/factories"

import { createRequest } from "./request"

// The daily limit with real concurrent connections, which PGlite has not.

describe("the daily limit on trusted requests", () => {
  const db = getDb()
  let orgId: string | undefined
  let userId: string | undefined
  let repoId: string | undefined
  afterAll(async () => {
    // Queueing woke the repository's line: leave no job behind for others.
    if (repoId) {
      await db.$executeRaw`DELETE FROM queue.jobs WHERE scope_id = ${repoId}`
    }
    if (orgId) await db.organization.delete({ where: { id: orgId } })
    if (userId) await db.user.delete({ where: { id: userId } })
    await db.$disconnect()
  })

  it("counts runs queued at the same moment one at a time", async () => {
    const stamp = `int-cap-${Date.now()}`
    const org = await makeOrg(db, { slug: stamp })
    orgId = org.id
    const app = await makeApp(db, { orgId, slug: stamp })
    const connection = await makeConnection(db, {
      id: stamp,
      orgId,
      installationId: stamp,
    })
    const repo = await makeRepo(db, {
      appId: app.id,
      connectionId: connection.id,
      fullName: `acme/${stamp}`,
    })
    repoId = repo.id
    const user = await db.user.create({
      data: {
        id: stamp,
        name: "Ana",
        email: `${stamp}@example.com`,
        emailVerified: true,
      },
    })
    userId = user.id

    const inputs = []
    // Ten asked at once, five a day allowed.
    for (let i = 0; i < 10; i++) {
      const request = await createRequest(db, {
        orgId,
        app: app.slug,
        text: `Request ${i} ${stamp}`,
        by: { userId, name: user.name },
        throughMcp: false,
        now: new Date(),
      })
      if (!request.ok) throw new Error(request.message)
      const issue = await db.issue.findUniqueOrThrow({
        where: { orgId_number: { orgId, number: request.number } },
      })
      const verdict = await db.verdict.create({
        data: {
          issueId: issue.id,
          source: "ai",
          kind: "fix",
          repoId: repo.id,
          trustedName: user.name,
        },
      })
      inputs.push({
        issueId: issue.id,
        repoId: repo.id,
        verdictId: verdict.id,
        mustBeTrusted: true,
      })
    }
    const results = await Promise.all(
      inputs.map((input) => queueFixRun(db, input)),
    )
    expect(results.filter((result) => result.ok)).toHaveLength(5)
    expect(
      await db.fixRun.count({
        where: { orgId, trustedPerson: `admin:${userId}` },
      }),
    ).toBe(5)
  })
})
