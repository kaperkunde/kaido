import { afterAll, describe, expect, it } from "vitest"

import { createFakeEmbeddings } from "@/lib/core/embeddings/fake"
import { setIssueEmbedding } from "@/lib/core/vectors"
import { getDb } from "@/lib/db"
import { makeIssue, makeOrg, makeApp } from "@/test/factories"

import { nearestIssue } from "./match"

// The nearest-neighbour query on a real, migrated Postgres with pgvector.

describe("the nearest issue", () => {
  const db = getDb()
  let orgId: string | undefined
  afterAll(async () => {
    if (orgId) await db.organization.delete({ where: { id: orgId } })
    await db.$disconnect()
  })

  it("is found by cosine similarity", async () => {
    const stamp = Date.now()
    const org = await makeOrg(db, { slug: `int-${stamp}` })
    orgId = org.id
    const app = await makeApp(db, { orgId: org.id, slug: `int-${stamp}` })
    const provider = createFakeEmbeddings()
    provider.setSimilarity("stored", "asked", 0.85)
    const result = await provider.embed(["stored", "asked"])
    if (!result.ok) throw new Error(result.message)
    const [stored, asked] = result.embeddings
    const issue = await makeIssue(db, { appId: app.id })
    await setIssueEmbedding(db, issue.id, stored!, provider)

    const match = await nearestIssue(db, {
      appId: app.id,
      vector: asked!,
      provider,
      now: new Date(),
    })
    expect(match?.issueId).toBe(issue.id)
    expect(match?.similarity).toBeCloseTo(0.85, 4)
  })
})
