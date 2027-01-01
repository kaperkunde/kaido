import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type {
  ForgeAdapter,
  ForgePullRequestState,
  RepoName,
} from "@/lib/core/contracts/forge"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import { fixerOf } from "@/lib/core/fix/fixer"
import { endSession, noteWorks } from "@/lib/core/fix/left-session"
import { CI_SETTLE_MS } from "@/lib/core/fix/machine"
import { pullIsHeld } from "@/lib/core/fix/pause-held"
import { wakeRepo } from "@/lib/core/fix/queue"
import { ownChecks } from "@/lib/core/batches/line"
import type { Db } from "@/lib/db"
import {
  Prisma,
  type PullRun,
  type PullRunState,
} from "@/lib/generated/prisma/client"
import { HOLD, MERGE, OPINION, PULL_RUN, PULLS } from "@/lib/strings/pulls"
import { STATE_ERRORS } from "@/lib/strings/state"

import { blockOfRun, stuckOf, type MergeBlock } from "./block"
import { sharedHead } from "./care"
import { fixClaim, mergesItself } from "./claims"
import { startOver, whatFails, withAnswer, withFailure } from "./failures"
import { readHold } from "./hold"
import { look } from "./look"
import { saysToFix } from "./opinion"
import { markPullsStale } from "./read"
import { advancePull, checksBefore, finishMerge } from "./run"
import {
  activeKey,
  isOver,
  isStuck,
  movePull,
  restsOn,
  restsUntil,
} from "./store"

/**
 * A person presses Merge. What they approve is the head commit they saw, and
 * whatever the fixer adds to it to get it green: anything else drops the merge.
 * Without a press Kaido merges only by a verdict, where an admin turned that on
 * (./judge).
 */

export type MergeInput = {
  orgId: string
  repoId: string
  number: number
  /** The head commit and base branch the person saw. */
  head: string
  base: string
  /** The person was told that the fixer works first, and then it merges. */
  fix: boolean
  /**
   * They want what Kaido's opinion found (`fix`) put right by the fixer before
   * the merge, also where the checks pass.
   */
  fixFirst?: boolean
  /** The person was told that there are no checks. */
  acceptNoChecks: boolean
  /** Checks that never ran, which the person was told and merges without. */
  acceptMissing?: string[]
  /**
   * The reason not to merge it yet, which the person was told: a hold
   * (./hold), or what the opinion says to fix first.
   */
  acceptHold?: string
  by: string
  mcp: boolean
  now: Date
}

type Asked = { runId: string; state: PullRunState; already: boolean }
/** `block`: what a person has to do before it goes on. */
export type Merge = Asked & { block: MergeBlock | null }

const answer = (run: PullRun, already = false) =>
  ok({ runId: run.id, state: run.state, already })

export async function requestMerge(
  db: Db,
  input: MergeInput,
): Promise<Result<Merge>> {
  const asked = await request(db, input)
  if (!asked.ok) return asked
  const run = await db.pullRun.findUniqueOrThrow({
    where: { id: asked.runId },
  })
  return ok({ ...asked, block: await blockOfRun(db, run) })
}

async function request(
  db: Db,
  input: MergeInput,
  again = false,
): Promise<Result<Asked>> {
  const repo = await db.repo.findFirst({
    where: { id: input.repoId, orgId: input.orgId },
    include: { connection: { select: { provider: true } } },
  })
  if (!repo) return fail("NOT_FOUND", MERGE.noRepo)
  if (repo.connection.provider !== "github") {
    return fail("INVALID", MERGE.github)
  }
  if (await pullIsHeld(db, { repoId: repo.id, prNumber: input.number })) {
    return fail("CONFLICT", STATE_ERRORS.pullHeld)
  }
  const seen = await look(db, { repoId: repo.id, prNumber: input.number })
  if (!seen.ok) return seen
  const { pr, linked, sha } = seen
  const key = activeKey(repo.id, input.number)
  let existing = await db.pullRun.findUnique({ where: { activeKey: key } })

  if (pr.merged) return fail("CONFLICT", MERGE.merged)
  if (pr.state === "closed") return fail("CONFLICT", PULL_RUN.closed)
  if (pr.draft) return fail("CONFLICT", MERGE.draft)
  if (sha !== input.head || pr.base !== input.base) {
    return fail("CONFLICT", MERGE.changed)
  }
  // A fix run about to merge it itself would race this.
  const claimed = await fixClaim(db, repo.id, {
    number: input.number,
    head: pr.head,
  })
  if (claimed && mergesItself(claimed, { ...input, base: pr.base })) {
    return fail("CONFLICT", MERGE.byFix(claimed.number))
  }
  // On screen the button says what it does. Where that is no longer so, nothing
  // happens. Another assistant is told what the person has to agree to.
  const confirm = (what: string) =>
    fail("CONFLICT", input.mcp ? what : MERGE.changed)

  const held = await readHold(db, linked, {
    repoId: repo.id,
    number: input.number,
    head: sha,
  })
  if (!held.ok) return held
  const acceptedHold =
    held.why &&
    (input.acceptHold ?? (existing?.merge ? existing.acceptedHold : null))
  if (held.why && acceptedHold !== held.why) {
    // Their list may not show it yet.
    await markPullsStale(db, repo.id, input.now)
    return fail("CONFLICT", input.mcp ? HOLD.confirm(held.why) : held.why)
  }

  const onGithub = held.ciFiles.length > 0 && !repo.mergeWorkflows
  const stuck = existing?.merge && isStuck(existing)
  if (
    existing &&
    stuckOf(existing)?.code === "permission" &&
    existing.headSha === sha &&
    existing.baseRef === pr.base
  ) {
    // Nothing for the fixer: is the permission there by now?
    await advancePull(db, existing, input.now)
    const after = await db.pullRun.findUniqueOrThrow({
      where: { id: existing.id },
    })
    return after.state === "stopped"
      ? fail("CONFLICT", after.outcome ?? MERGE.again)
      : answer(after, true)
  }
  // They saw the head with the protected files the fixer changed: that is the
  // press these wait for.
  const seenNow =
    existing?.headSha === sha && existing.protectedFiles.length > 0
  if (existing?.merge && !stuck && !seenNow) {
    // The person does not want to wait until the update is older.
    const rests = restsUntil(existing, input.now) ? restsOn(existing) : []
    if (
      existing.headSha === sha &&
      rests.length > 0 &&
      rests.every((name) => input.acceptMissing?.includes(name))
    ) {
      const goesOn = await movePull(
        db,
        existing,
        { acceptedHold, awaits: Prisma.DbNull },
        input.now,
        PULL_RUN.notRested,
        PULL_RUN.by(input.by, input.mcp),
        { without: { head: sha, names: rests } },
      )
      return goesOn ? answer(goesOn, true) : fail("CONFLICT", MERGE.again)
    }
    if (existing.acceptedHold === acceptedHold) return answer(existing, true)
    const told = await movePull(db, existing, { acceptedHold }, input.now)
    return told ? answer(told, true) : fail("CONFLICT", MERGE.again)
  }
  if (existing && onGithub && !stuck) return fail("CONFLICT", MERGE.onGithub)
  // One that waits for a person has no session: a new press takes its place
  // where they pushed what was missing themselves.
  const older =
    existing !== null &&
    (existing.headSha !== sha || (stuck && existing.baseRef !== pr.base))
  if (existing && older) {
    if (existing.state !== "queued" && !stuck)
      return fail("CONFLICT", MERGE.older)
    await movePull(
      db,
      existing,
      { state: "cancelled", outcome: PULL_RUN.pushed, blockedOn: null },
      input.now,
      PULL_RUN.state.cancelled,
    )
    // One that waited for usage still has its session.
    if (existing.sessionId)
      await (await fixerOf(db, existing)).archive(existing.sessionId)
    existing = null
  }
  // A fix run at work on it goes first anyway.
  const wrong =
    claimed || held.why
      ? null
      : await saysToFix(db, {
          repoId: repo.id,
          prNumber: input.number,
          headSha: sha,
          baseRef: pr.base,
        })
  const advice = wrong === null ? null : OPINION.fixFirst(wrong)
  /** They merge it as it is, and were not told what is wrong with it. */
  const untold = () => {
    if (advice === null || input.acceptHold === advice) return null
    return fail(
      "CONFLICT",
      input.mcp ? OPINION.confirmMerge(advice) : MERGE.changed,
    )
  }
  if (input.fixFirst && wrong === null) return confirm(MERGE.changed)
  if (input.fixFirst && existing) return fail("CONFLICT", OPINION.working)
  // The fixer would have closed it, and a person wants it in.
  const keep =
    (await db.pullRun.count({
      where: {
        repoId: repo.id,
        prNumber: input.number,
        closeWhy: { not: null },
      },
    })) > 0
  const by = PULL_RUN.by(input.by, input.mcp)
  if (existing) {
    // The fixer is at it already: merge when it is green.
    if (!input.fix) return confirm(MERGE.confirmWorking)
    const refused = stuck ? null : untold()
    if (refused) return refused
    if (stuck) {
      // What a batch found is tested again too.
      await db.mergeEntry.deleteMany({
        where: { repoId: repo.id, prNumber: input.number, batchId: null },
      })
    }
    const attached = await movePull(
      db,
      existing,
      {
        ...(stuck
          ? {
              ...(await afresh(linked, repo, pr, existing)),
              failures: withAnswer(startOver(existing), existing.ask),
            }
          : {}),
        merge: true,
        mergeBy: input.by,
        // The update they saw, which a bot's rebase has to stay.
        title: pr.title.slice(0, 300),
        keep,
        acceptedHold,
        mayFix: true,
        // What a session said of it before counts no more.
        verdict: null,
        reason: null,
        waitsUntil: null,
        fresh: true,
        acceptNoChecks: input.acceptNoChecks,
        protectedFiles: [],
        protectedWhy: null,
      },
      input.now,
      PULL_RUN.asked,
      by,
      // Only with `fix` does a press get this far.
      { fix: true },
    )
    if (!attached) return fail("CONFLICT", MERGE.again)
    if (stuck) await wakeRepo(db, repo.id, "pull request to merge")
    return answer(attached)
  }

  const read = await linked.forge.getChecks(linked.repo, sha)
  if (!read.ok) return read
  const checks = ownChecks(repo, read.runs)
  if (claimed && !input.fix) return confirm(MERGE.confirmWorking)
  // What is wrong with it is the fix run's until that is done.
  const red =
    !claimed &&
    (Boolean(input.fixFirst) ||
      pr.mergeable === false ||
      checks.runs.some((check) => check.state === "failed"))
  const running =
    claimed !== null ||
    pr.mergeable === null ||
    checks.skipped.length > 0 ||
    checks.runs.some((check) => check.state === "pending") ||
    repo.requiredChecks.some(
      (name) => !checks.runs.some((check) => check.name === name),
    )
  // The fixer may put it right: the merge is a person's on GitHub.
  if (onGithub && !red) return fail("CONFLICT", MERGE.onGithub)
  const fixable = pr.ownBranch && repo.fixingEnabled
  if (red && fixable) {
    const listed = await linked.forge.listOpenPullRequests(linked.repo)
    if (!listed.ok) return listed
    if (sharedHead(pr.head, repo, listed)) return fail("CONFLICT", MERGE.shared)
  }
  if (red) {
    if (!pr.ownBranch) return fail("CONFLICT", MERGE.fork)
    if (!repo.fixingEnabled) {
      return fail("CONFLICT", MERGE.fixingOff(repo.fullName))
    }
    // Conflicts alone need no other yes than the one to the merge.
    const alone =
      !input.fixFirst &&
      !onGithub &&
      !checks.runs.some((check) => check.state === "failed")
    if (!input.fix && !alone) {
      return confirm(onGithub ? MERGE.confirmFixOnly : MERGE.confirmFix)
    }
  }
  const refused = red && input.fix ? null : untold()
  if (refused) return refused
  if (!red && !running && checks.runs.length === 0 && !input.acceptNoChecks) {
    return confirm(MERGE.confirmNoChecks)
  }

  // A run gave up on checks that never ran on this head: they are named, and
  // the person says to merge without them.
  const gaveUp = await db.pullRun.findFirst({
    where: {
      repoId: repo.id,
      prNumber: input.number,
      headSha: sha,
      NOT: { missingChecks: { isEmpty: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { missingChecks: true },
  })
  const absent = (gaveUp?.missingChecks ?? []).filter(
    (name) => !checks.runs.some((check) => check.name === name),
  )
  const told = input.acceptMissing ?? []
  if (!red && !claimed && absent.some((name) => !told.includes(name))) {
    return confirm(MERGE.confirmMissing(oneLine(absent.join(", "))))
  }
  const accepted = red ? [] : absent

  // What the last session asked about it, which this press answers.
  const asked =
    red && pr.mergeable === false
      ? await db.pullRun.findFirst({
          where: { repoId: repo.id, prNumber: input.number, headSha: sha },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { ask: true },
        })
      : null
  const failures = asked?.ask
    ? withAnswer(
        withFailure(
          { failures: [] },
          "code",
          await whatFails(linked, [], pr.base),
        ).failures,
        asked.ask,
      )
    : []

  const at = input.now
  // Checks start at a push. Where none have by now and they said to merge
  // without, there is nothing to wait for; after a newer push, what is left.
  const settled = new Date(at.getTime() - CI_SETTLE_MS)
  const quiet =
    input.acceptNoChecks && checks.runs.length === 0 && pr.updatedAt
      ? pr.updatedAt
      : at
  const since = new Date(Math.min(Math.max(+quiet, +settled), +at))
  const { count } = await db.pullRun.createMany({
    // Pressed twice at once: one run.
    skipDuplicates: true,
    data: {
      orgId: repo.orgId,
      repoId: repo.id,
      prNumber: input.number,
      activeKey: key,
      title: pr.title.slice(0, 300),
      headRef: pr.head,
      baseRef: pr.base,
      state: red ? "queued" : "checking",
      trigger: "merge",
      askedBy: input.by,
      merge: true,
      mergeBy: input.by,
      keep,
      acceptedHold,
      failures,
      toFix: red ? wrong : null,
      // A press on screen stays wanted, also where checks fail after it.
      mayFix: (input.fix || !input.mcp) && fixable,
      conflicted: pr.mergeable === false,
      heldById: claimed?.id,
      acceptNoChecks: input.acceptNoChecks,
      acceptedChecks: claimed ? [] : accepted,
      fresh: true,
      startSha: sha,
      headSha: sha,
      checkingAt: red ? null : since,
      createdAt: at,
      updatedAt: at,
      timeline: [
        {
          at: at.toISOString(),
          event: PULL_RUN.asked,
          detail: by,
          ...(input.fix ? { fix: true } : {}),
        },
      ],
    },
  })
  const run = await db.pullRun.findUnique({ where: { activeKey: key } })
  if (!run) return fail("CONFLICT", MERGE.again)
  if (count === 0) {
    if (run.merge) return answer(run, true)
    // The rule queued one a moment ago: the press goes onto that one.
    return again ? fail("CONFLICT", MERGE.again) : request(db, input, true)
  }
  if (red) {
    await wakeRepo(db, repo.id, "pull request to merge")
    return answer(run)
  }
  // Merged at once only where every check that must show is known and passed.
  // Else CI may not have registered yet: the run waits for it to settle.
  const none = checks.runs.length === 0 && since <= settled
  if (running || (repo.requiredChecks.length === 0 && !none)) {
    return answer(run)
  }
  const before = await checksBefore(db, linked, run)
  if (!before.ok) return before
  const expected = [...before.names, ...before.held].filter(
    (name) => !accepted.includes(name),
  )
  if (expected.some((name) => !checks.runs.some((c) => c.name === name))) {
    return answer(run)
  }

  await finishMerge(db, run, { pr, linked }, at)
  const after = await db.pullRun.findUniqueOrThrow({ where: { id: run.id } })
  return after.state === "stopped"
    ? fail("CONFLICT", after.outcome ?? MERGE.again)
    : answer(after)
}

/** Where a merge that needed a person starts from, when they press again. */
async function afresh(
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  { fixingEnabled }: { fixingEnabled: boolean },
  pr: ForgePullRequestState,
  run: PullRun,
) {
  const checks = await forge.getChecks(repo, run.headSha)
  const red =
    pr.mergeable === false ||
    (checks.ok && checks.runs.some((check) => check.state === "failed"))
  const fixes = red && pr.ownBranch && fixingEnabled
  return {
    state: fixes ? ("queued" as const) : ("checking" as const),
    checkingAt: fixes ? null : run.checkingAt,
    attempts: 0,
    blockedOn: null,
    error: null,
  }
}

/**
 * Takes back a waiting merge. A run the press started ends with its session;
 * one that was at work already goes on, and merges nothing.
 */
export async function cancelMerge(
  db: Db,
  input: {
    orgId: string
    runId: string
    by: string
    mcp: boolean
    now: Date
  },
): Promise<Result<{ runId: string }>> {
  // Twice: a pass may write between the read and the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await db.pullRun.findFirst({
      where: { id: input.runId, orgId: input.orgId },
    })
    if (!run) return fail("NOT_FOUND", PULLS.noRun)
    if (isOver(run.state) || !run.merge) {
      return fail("CONFLICT", MERGE.nothingWaits)
    }
    if (run.state === "merging") return fail("CONFLICT", PULLS.busy)
    const by = PULL_RUN.by(input.by, input.mcp)
    const whole = run.trigger === "merge"
    const cancelled = await movePull(
      db,
      run,
      whole
        ? {
            state: "cancelled",
            merge: false,
            outcome: PULL_RUN.cancelledBy(input.by),
            blockedOn: null,
          }
        : {
            merge: false,
            mergeBy: null,
            blockedOn: null,
            heldById: null,
            // A verdict must not bring back what a person took back.
            ...(run.judging
              ? {
                  judging: false,
                  verdict: "person" as const,
                  reason: PULL_RUN.cancelledBy(input.by),
                  waitsUntil: null,
                }
              : {}),
          },
      input.now,
      PULL_RUN.cancelledMerge,
      by,
    )
    if (!cancelled) continue
    if (whole && (await endSession(db, cancelled, input.now))) {
      await noteWorks(db, cancelled, input.now)
    }
    await wakeRepo(db, cancelled.repoId, "merge cancelled")
    return ok({ runId: run.id })
  }
  return fail("CONFLICT", MERGE.again)
}
