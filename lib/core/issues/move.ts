import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { LIVE } from "@/lib/core/apps/live"
import type { Decider } from "@/lib/core/contracts/seams"
import { endRuns } from "@/lib/core/fix/end"
import { FIXER_REPORTER } from "@/lib/core/fix/findings"
import { liveRun } from "@/lib/core/fix/live"
import { ingestReport } from "@/lib/core/intake/ingest"
import { LINKED_FIRST } from "@/lib/core/repos/links"
import { applyDecision } from "@/lib/core/review/execute"
import type { Db } from "@/lib/db"
import { RESUME } from "@/lib/strings/fix"
import { MOVE } from "@/lib/strings/review"

import { moveToApp, staysWithApp } from "./app-choice"
import { shortRepo } from "./labels"
import { leavesPrivate, moveKey } from "./private-words"

/**
 * The work an issue asks for belongs in another repository of the
 * organization: the fix starts there, and the issue goes to the app that uses
 * that one, unless its own app does. Only a person does it.
 */

type Moving = { id: string; orgId: string; appId: string }

/** Prefer keeping the issue with its app when a repository is shared. */
async function destinations(db: Db, issue: Moving, repoId?: string) {
  const repos = await db.repo.findMany({
    where: {
      ...(repoId !== undefined ? { id: repoId } : {}),
      orgId: issue.orgId,
      connection: { provider: "github" },
      apps: { some: { app: LIVE } },
    },
    orderBy: { fullName: "asc" },
    select: {
      id: true,
      fullName: true,
      fixingEnabled: true,
      apps: {
        where: { app: LIVE },
        orderBy: LINKED_FIRST,
        select: { app: { select: { id: true, name: true } } },
      },
    },
  })
  return repos.map(({ apps, ...repo }) => {
    const { app } = apps.find(({ app }) => app.id === issue.appId) ?? apps[0]!
    return { ...repo, appId: app.id, app: app.name }
  })
}

/** Only cross-app suggestions are moves. Ordinary fixes stay ordinary fixes. */
export async function movesTo(
  db: Db,
  issue: Moving,
  repoId: string,
  includeDisabled = false,
) {
  const [to] = await destinations(db, issue, repoId)
  return to && (to.fixingEnabled || includeDisabled) && to.appId !== issue.appId
    ? { repoId, appId: to.appId, app: to.app }
    : null
}

/**
 * What a person picks from, with those that have fixing off. Not the one its
 * fix is in, and nothing where its app's only repository is all there is.
 */
export async function moveChoices(db: Db, issue: Moving) {
  const [repos, live] = await Promise.all([
    destinations(db, issue),
    liveRun(db, issue.id),
  ])
  if (repos.length === 1 && repos[0]!.appId === issue.appId) return []
  return repos.filter((repo) => repo.id !== live?.repoId)
}

/** What a person is told before it goes there, or null. */
export async function moveWarning(
  db: Db,
  issue: Moving & { forgeRepoId: string | null },
  repoId: string,
): Promise<string | null> {
  const to = await db.repo.findUniqueOrThrow({
    where: { id: repoId },
    select: { id: true, fullName: true, private: true },
  })
  return (await leavesPrivate(db, issue, to))
    ? MOVE.mayBePublic(shortRepo(to.fullName))
    : null
}

/** Every repository an issue could move to with its fix. */
export async function movesFor(
  db: Db,
  issue: Moving,
): Promise<{ id: string; fullName: string; app: string }[]> {
  return (await destinations(db, issue))
    .filter((to) => to.fixingEnabled && to.appId !== issue.appId)
    .map(({ id, fullName, app }) => ({ id, fullName, app }))
}

export async function moveIssue(
  db: Db,
  input: {
    issueId: string
    repoId: string
    by: Decider
    now: Date
    /** They were told `moveWarning`, and said yes. */
    acceptPublic?: boolean
  },
): Promise<
  Result<{ number: number; app: string; already: boolean; copied: boolean }>
> {
  const { issueId, repoId, by, now } = input
  const issue = await db.issue.findUnique({
    where: { id: issueId },
    include: { app: { select: { name: true } } },
  })
  if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
  if (issue.status === "closed") return fail("CONFLICT", MOVE.closed)
  const [to] = await destinations(db, issue, repoId)
  const live = await liveRun(db, issueId)
  // Pressed twice, say: its fix is there already, and so is the issue.
  if (live?.repoId === repoId && (!to || to.appId === issue.appId)) {
    return ok({
      number: issue.number,
      app: issue.app.name,
      already: true,
      copied: false,
    })
  }
  if (!to) return fail("INVALID", MOVE.nowhere, { field: "repoId" })
  if (!to.fixingEnabled) {
    return fail("INVALID", MOVE.off(to.fullName), { field: "repoId" })
  }
  if (
    live &&
    (live.prNumber !== null || ["pr_open", "pr_for_human"].includes(live.state))
  ) {
    return fail("CONFLICT", MOVE.pullOpen)
  }
  const warning = input.acceptPublic
    ? null
    : await moveWarning(db, issue, repoId)
  if (warning) return fail("CONFLICT", warning, { field: "acceptPublic" })
  // They said where it is fixed, and nothing of a merge: that stays theirs.
  const fix = (id: string, reasoning: string) =>
    applyDecision(db, {
      issueId: id,
      // What the fix elsewhere was to read is not for this one.
      decision: { kind: "fix", repoId, delivery: "pr", reads: [], reasoning },
      source: "human",
      by,
      now,
    })

  if (to.appId === issue.appId || !(await staysWithApp(db, issueId))) {
    await endRuns(db, issueId, now, RESUME.moved)
    await db.issue.updateMany({
      where: { id: issueId, status: "fix_running" },
      data: { status: "open" },
    })
    const moved = await moveToApp(db, { issueId, appId: to.appId, by, now })
    if (!moved.ok) return moved
    const fixed = await fix(
      issueId,
      to.appId === issue.appId
        ? MOVE.here(to.fullName)
        : MOVE.reason(issue.app.name),
    )
    if (!fixed.ok) return fixed
    return ok({
      number: issue.number,
      app: to.app,
      already: false,
      copied: false,
    })
  }

  // What this app's own users sent stays here. The other app gets an issue of
  // its own, in Kaido's words, and this one waits for it.
  const text = [issue.title, issue.publicSummary].filter(Boolean).join("\n\n")
  if (!text) return fail("CONFLICT", MOVE.noWords)
  const filed = await ingestReport(db, {
    appId: to.appId,
    channel: "fixer",
    text,
    reporter: { externalId: FIXER_REPORTER },
    confidential: issue.confidential,
    filedBy: MOVE.from(issue.number, by.name),
    // Pressed twice, or stopped half-way: one issue all the same.
    sendKey: moveKey(issueId, to.appId),
    now,
  })
  if (!filed.ok) return filed
  const target = filed.issue!
  const row = await db.issue.findUniqueOrThrow({
    where: { orgId_number: { orgId: issue.orgId, number: target.number } },
    select: { id: true, status: true },
  })
  if (row.status !== "closed") {
    const fixed = await fix(row.id, MOVE.reason(issue.app.name))
    if (!fixed.ok) return fixed
  }
  await endRuns(db, issueId, now, RESUME.moved)
  const waits = await applyDecision(db, {
    issueId,
    decision: {
      kind: "hold",
      waitsFor: target.number,
      reasoning: MOVE.waits(target.number, to.app),
    },
    source: "human",
    by,
    now,
  })
  if (!waits.ok) return waits
  return ok({
    number: target.number,
    app: to.app,
    already: false,
    copied: true,
  })
}
