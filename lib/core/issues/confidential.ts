import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import type { Decider } from "@/lib/core/contracts/seams"
import {
  endReproducing,
  tellConfidential,
  tellPullConfidential,
} from "@/lib/core/fix/confidential"
import { LISTENING, UNFINISHED_STATES } from "@/lib/core/fix/states"
import { withLock } from "@/lib/core/forge/lock"
import { lockApp } from "@/lib/core/intake/ingest"
import { onPortal } from "@/lib/core/portal/status"
import type { Db } from "@/lib/db"
import { Prisma } from "@/lib/generated/prisma/client"
import { confidentialCopy, confidentialLeft } from "@/lib/strings/trust"

import { withIssueLock } from "./lock"

/**
 * An issue is made confidential after it was filed, or no longer is. What
 * keeps it with the team reads `Issue.confidential` at the moment something
 * would go out, so all of it holds from then on. What was out before stays
 * there: Kaido says what it is and deletes nothing.
 */

/** One thing that had left Kaido, in plain words. */
export const leftSchema = z.array(
  z.object({ text: z.string(), url: z.string().nullable() }),
)
export type Left = z.infer<typeof leftSchema>

export const readLeft = (value: unknown): Left =>
  leftSchema.safeParse(value).data ?? []

export type ConfidentialSet = {
  already: boolean
  left: Left
  /** Fix runs whose session was told now. */
  told: number[]
  /** Fix runs whose session hears it when it can take a message. */
  notYetTold: number[]
}

const ISSUE_REF = /^issue:(\d+)$/

async function whatLeft(db: Db, issueId: string): Promise<Left> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    include: {
      app: { select: { portalEnabled: true } },
      forgeRepo: { select: { fullName: true } },
      reports: {
        where: { channel: "forge", forgeRef: { startsWith: "issue:" } },
        orderBy: { createdAt: "asc" },
        select: { forgeRef: true, repo: { select: { fullName: true } } },
      },
      fixRuns: {
        orderBy: { number: "asc" },
        include: { repo: { select: { fullName: true } } },
      },
    },
  })
  const left: Left = []
  const add = (text: string, url: string | null = null) => {
    if (!left.some((item) => item.text === text)) left.push({ text, url })
  }

  if (issue.forgeRepo && issue.forgeNumber) {
    add(
      confidentialLeft.forgeIssue(issue.forgeRepo.fullName, issue.forgeNumber),
      issue.forgeUrl,
    )
  }
  for (const { forgeRef, repo } of issue.reports) {
    const number = ISSUE_REF.exec(forgeRef ?? "")?.[1]
    if (repo && number) {
      add(confidentialLeft.forgeIssue(repo.fullName, Number(number)))
    }
  }
  for (const run of issue.fixRuns) {
    const { fullName } = run.repo
    if (run.prNumber) {
      add(confidentialLeft.pull(fullName, run.prNumber), run.prUrl)
    } else if (run.branch) {
      add(confidentialLeft.branch(fullName, run.branch))
    } else if (
      run.state === "starting" ||
      (run.sessionId && UNFINISHED_STATES.includes(run.state))
    ) {
      add(confidentialLeft.atWork(run.number))
    }
    if (run.testBranch) add(confidentialLeft.branch(fullName, run.testBranch))
  }
  if (issue.app.portalEnabled && onPortal(issue)) add(confidentialLeft.page)

  const sent = await db.notification.groupBy({
    by: ["channel"],
    where: { issueId, status: "sent" },
    _count: { _all: true },
  })
  const count = (channel: string) =>
    sent.find((row) => row.channel === channel)?._count._all ?? 0
  if (count("email")) add(confidentialLeft.emails(count("email")))
  if (count("webhook")) add(confidentialLeft.webhooks(count("webhook")))

  const related = await db.issue.findMany({
    where: {
      orgId: issue.orgId,
      id: { not: issueId },
      confidential: false,
      OR: [
        { duplicateOfId: issueId },
        ...(issue.duplicateOfId ? [{ id: issue.duplicateOfId }] : []),
        { findings: { some: { fixRun: { issueId } } } },
      ],
    },
    orderBy: { number: "asc" },
    select: { number: true },
  })
  if (related.length > 0) {
    add(confidentialLeft.related(related.map((row) => row.number)))
  }
  return left
}

/** Tells the sessions at work; one that waits hears it when it goes on. */
async function tellSessions(db: Db, issueId: string, now: Date) {
  const runs = await db.fixRun.findMany({
    where: {
      issueId,
      state: { in: UNFINISHED_STATES },
      toldConfidentialAt: null,
      OR: [{ sessionId: { not: null } }, { state: "starting" }],
    },
    orderBy: { number: "asc" },
  })
  const told: number[] = []
  const notYetTold: number[] = []
  for (const run of runs) {
    if (run.step === "reproduce") {
      // Elsewhere its next pass does it (lib/core/fix/machine.ts).
      if (LISTENING.includes(run.state)) await endReproducing(db, run, now)
      continue
    }
    const sent = await tellConfidential(db, run)
    ;(sent ? told : notYetTold).push(run.number)
  }
  const pulls = await db.fixRun.findMany({
    where: { issueId, prNumber: { not: null } },
    select: { repoId: true, prNumber: true },
  })
  for (const { repoId, prNumber } of pulls) {
    const working = await db.pullRun.findMany({
      where: { repoId, prNumber: prNumber!, toldConfidentialAt: null },
    })
    for (const run of working) await tellPullConfidential(db, run)
  }
  return { told, notYetTold }
}

export async function setConfidential(
  db: Db,
  input: { issueId: string; confidential: boolean; by: Decider; now: Date },
): Promise<Result<ConfidentialSet>> {
  const { issueId, confidential, by, now } = input
  const set = await withIssueLock(issueId, () =>
    // Not while a copy is on its way to the forge: it would not be named.
    withLock(`outlet:${issueId}`, async () => {
      const issue = await db.issue.findUnique({ where: { id: issueId } })
      if (!issue) return null
      if (issue.confidential === confidential) {
        return { already: true, left: readLeft(issue.confidentialLeft) }
      }
      const left = confidential ? await whatLeft(db, issueId) : []
      await db.$transaction(async (tx) => {
        // A report that is being matched joins before this, or not at all.
        await lockApp(tx, issue.appId)
        await tx.issue.update({
          where: { id: issueId },
          data: {
            confidential,
            confidentialLeft: confidential ? left : Prisma.DbNull,
          },
        })
        await tx.activityEntry.create({
          data: {
            issueId,
            type: "status",
            authorId: by.userId,
            authorName: by.name,
            body: confidential ? confidentialCopy.made : confidentialCopy.off,
            createdAt: now,
          },
        })
      })
      return { already: false, left }
    }),
  )
  if (!set) return fail("NOT_FOUND", "That issue does not exist.")
  // Without the lock: a run that ends here takes it to settle the issue.
  const sessions = confidential
    ? await tellSessions(db, issueId, now)
    : { told: [], notYetTold: [] }
  return ok({ ...set, ...sessions })
}
