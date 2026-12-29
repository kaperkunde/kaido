import type {
  ForgeAdapter,
  ForgeCheckRun,
  RepoName,
} from "@/lib/core/contracts/forge"
import { MAX_QUEUE_MS } from "@/lib/core/fix/free-machine"
import { isUnderWay } from "@/lib/core/fix/restart"
import { advance, landedFix, NO_CHECKS_MS } from "@/lib/core/fix/machine"
import { heldPulls } from "@/lib/core/fix/pause-held"
import { forgeFor } from "@/lib/core/forge"
import { withIssueLock } from "@/lib/core/issues/lock"
import { advancePull, landedPull } from "@/lib/core/pulls/run"
import type { Db } from "@/lib/db"
import {
  Prisma,
  type MergeBatch,
  type MergeEntry,
  type Repo,
} from "@/lib/generated/prisma/client"
import { BATCH } from "@/lib/strings/batches"

import {
  failedWith,
  passedOf,
  testedIn,
  testsWith,
  type SeenRun,
} from "./history"
import { isCut, judgeBatch, leftOut, standsAt } from "./judge"
import { inLine, type BatchVerdict } from "./line"
import {
  batchKey,
  branchFor,
  buildBranch,
  membersOf,
  moveBatch,
  UNDER_WAY,
} from "./store"

/**
 * Merges that are tested together. One batch for each base branch at a time:
 * the newest base branch with every member merged in, on a branch of its own.
 * Green, the base branch moves forward to that very commit. Red, each half is
 * tested by itself, down to the one that fails. Every step is stored before
 * the next, so a restart goes on where it was. Before a member is taken in and
 * before it lands, its own run looks at it once more (./line).
 */

type Linked = { forge: ForgeAdapter; repo: RepoName }
type Place = { db: Db; repo: Repo; linked: Linked; now: Date }

/** How long one that cannot pass on a commit of the base branch waits there. */
const RED_BASE_MS = 6 * 60 * 60_000
/** Steps in one pass that need no waiting between them. */
const STEPS_MAX = 8

/**
 * So often a batch starts anew because its base branch moved. After that a test
 * is finished first, and when it was in vain so often again, a person decides.
 */
const MOVES_MAX = 3

/**
 * So often GitHub gives up on its queue in the time a test may wait there, and
 * so often may something else cancel it.
 */
const CUTS_MAX = Math.ceil(MAX_QUEUE_MS / (24 * 60 * 60_000))

const transient = (code: string) =>
  code === "UNAVAILABLE" || code === "RATE_LIMITED"

const entriesOf = (db: Db, batchId: string) =>
  db.mergeEntry.findMany({
    where: { batchId },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  })

const isActive = (batch: MergeBatch | null): batch is MergeBatch =>
  batch !== null && UNDER_WAY.includes(batch.state)

/** Its run goes one step on: it looks, joins again, or acts on a verdict. */
async function step(
  { db, now }: Pick<Place, "db" | "now">,
  entry: MergeEntry,
): Promise<void> {
  try {
    if (entry.fixRunId) {
      const run = await db.fixRun.findUnique({ where: { id: entry.fixRunId } })
      if (run?.state === "waiting_ci") await advance(db, run, now)
    } else if (entry.pullRunId) {
      const run = await db.pullRun.findUnique({
        where: { id: entry.pullRunId },
      })
      if (run?.state === "checking") await advancePull(db, run, now)
    }
  } catch (error) {
    // The run's own pass says more of it.
    console.error(
      "[batches] a look failed",
      error instanceof Error ? error.name : "error",
    )
  }
}

/** Takes out what no run stands behind any more, and what a person holds. */
async function sweep(db: Db, where: Prisma.MergeEntryWhereInput) {
  const entries = await db.mergeEntry.findMany({
    where,
    include: { pullRun: true, fixRun: true },
  })
  const held = new Map<string, number[]>()
  for (const repoId of new Set(entries.map((entry) => entry.repoId))) {
    held.set(repoId, await heldPulls(db, repoId))
  }
  // It gets in again by itself after the hold (`takeOutOfLine`).
  const gone = entries.filter(
    (entry) =>
      !inLine(entry) || held.get(entry.repoId)!.includes(entry.prNumber),
  )
  await db.mergeEntry.deleteMany({
    where: { id: { in: gone.map(({ id }) => id) } },
  })
}

/** Whether it may be merged right now, by all that its run looks at. */
async function lookAgain(
  place: Place,
  entry: MergeEntry,
): Promise<"ready" | "later" | "gone"> {
  const { db, now } = place
  if (+entry.okAt !== +now) await step(place, entry)
  await sweep(db, { id: entry.id })
  const after = await db.mergeEntry.findUnique({ where: { id: entry.id } })
  if (!after || after.verdict || after.batchId !== entry.batchId) return "gone"
  return +after.okAt === +now ? "ready" : "later"
}

/** Its branches go. What is not gone now is tried again in the next pass. */
async function cleanUp({ db, linked }: Place, batch: MergeBatch) {
  for (const name of [batch.branch, buildBranch(batch.branch)]) {
    const gone = await linked.forge.deleteBranch(linked.repo, name)
    if (!gone.ok && transient(gone.code)) return
  }
  await db.mergeBatch.updateMany({
    where: { id: batch.id },
    data: { cleaned: true },
  })
}

/** Those of batches that are over, unless the next one has the name now. */
async function cleanUpOld(place: Place) {
  const { db, repo } = place
  const old = await db.mergeBatch.findMany({
    where: { repoId: repo.id, cleaned: false, state: { notIn: UNDER_WAY } },
    take: 10,
  })
  for (const batch of old) {
    const taken = await db.mergeBatch.count({
      where: {
        repoId: repo.id,
        branch: batch.branch,
        activeKey: { not: null },
      },
    })
    if (taken === 0) await cleanUp(place, batch)
    else {
      await db.mergeBatch.update({
        where: { id: batch.id },
        data: { cleaned: true },
      })
    }
  }
}

/** The batch is over, and says this to the runs of its members. */
async function over(
  place: Place,
  batch: MergeBatch,
  state: "landed" | "split" | "failed" | "stopped" | "proven",
  outcome: string,
  verdict?: BatchVerdict,
): Promise<void> {
  const { db, now } = place
  const entries = await entriesOf(db, batch.id)
  const done = await db.$transaction(async (tx) => {
    const moved = await moveBatch(
      tx,
      batch,
      { state, outcome, error: null, queued: false },
      now,
      outcome,
    )
    if (moved) {
      await tx.mergeEntry.updateMany({
        where: { batchId: batch.id },
        data: { batchId: null, ...(verdict ? { verdict } : {}) },
      })
    }
    return moved
  })
  if (!done) return
  await cleanUp(place, done)
  if (!verdict) return
  for (const entry of entries) {
    await step(place, entry)
    await sweep(db, { id: entry.id })
  }
}

/** To be put together anew, from the newest base branch. */
const rebuild = (
  { db, now }: Place,
  batch: MergeBatch,
  event: string,
  change: Pick<
    Prisma.MergeBatchUncheckedUpdateManyInput,
    "tries" | "control" | "failing"
  > = { tries: 0, control: false, failing: Prisma.DbNull },
) =>
  moveBatch(
    db,
    batch,
    { ...change, state: "building", sha: null, queued: false, error: null },
    now,
    event,
  )

const countOf = ({ timeline }: MergeBatch, said: string) =>
  Array.isArray(timeline)
    ? (timeline as { event?: string }[]).filter(({ event }) => event === said)
        .length
    : 0
const movesOf = (batch: MergeBatch) => countOf(batch, BATCH.moved(batch.base))

/** It passed on a base branch that is an older one by now. */
async function outrun(place: Place, batch: MergeBatch): Promise<boolean> {
  if (movesOf(batch) < 2 * MOVES_MAX) {
    return Boolean(await rebuild(place, batch, BATCH.moved(batch.base)))
  }
  const said = BATCH.keepsMoving(batch.base)
  await over(place, batch, "stopped", said, { stop: said })
  return true
}

const trouble = ({ db, now }: Place, batch: MergeBatch, error: string) =>
  moveBatch(db, batch, { error }, now)

/** The base branch's newest commit. Null: not now. */
async function baseHead(
  place: Place,
  batch: MergeBatch,
): Promise<string | null> {
  const { forge, repo } = place.linked
  const found = await forge.getBranch(repo, batch.base)
  if (found.ok && found.branch) return found.branch.sha
  await trouble(place, batch, found.ok ? "The branch is gone." : found.message)
  return null
}

async function build(place: Place, current: MergeBatch): Promise<boolean> {
  const { db, linked, now } = place
  const { forge, repo } = linked
  const baseSha = await baseHead(place, current)
  if (!baseSha) return false
  const batch = await moveBatch(db, current, { baseSha }, now)
  if (!batch) return false
  const draft = buildBranch(batch.branch)
  // What a pass that did not finish left there.
  for (const name of [batch.branch, draft]) {
    const gone = await forge.deleteBranch(repo, name)
    if (!gone.ok) {
      await trouble(place, batch, gone.message)
      return false
    }
  }
  const empty = batch.trial
    ? BATCH.trialMessage
    : batch.control
      ? BATCH.baseMessage
      : null
  const made = await forge.createBranch(
    repo,
    draft,
    baseSha,
    empty ? { empty } : undefined,
  )
  if (!made.ok) {
    await trouble(place, batch, made.message)
    return false
  }
  let { sha } = made
  const entries = await entriesOf(db, batch.id)
  const inside: MergeEntry[] = []
  for (const entry of empty ? [] : entries) {
    const merged = await forge.mergeBranch(
      repo,
      {
        into: draft,
        from: entry.headSha,
        message: BATCH.message(entry.prNumber),
      },
      { workflows: entry.workflows },
    )
    if (merged.ok && merged.sha) {
      sha = merged.sha
      inside.push(entry)
      continue
    }
    if (!merged.ok && transient(merged.code)) {
      await trouble(place, batch, merged.message)
      return false
    }
    // Left out. With the base branch itself it waits for another one there: its
    // run sees the conflict too, and has the fixer solve it.
    await db.mergeEntry.updateMany({
      where: { id: entry.id },
      data: {
        batchId: null,
        ...(merged.ok || merged.code === "CONFLICT"
          ? inside.length === 0
            ? { redBase: baseSha, redAt: now }
            : {}
          : { verdict: { stop: BATCH.notBuilt(merged.message) } }),
      },
    })
  }
  if (!empty && inside.length === 0) {
    await over(place, batch, "stopped", BATCH.empty)
    return true
  }
  const pushed = await forge.createBranch(repo, batch.branch, sha)
  if (!pushed.ok) {
    await trouble(place, batch, pushed.message)
    return false
  }
  await forge.deleteBranch(repo, draft)
  const members = (empty ? entries : inside).map((entry) => ({
    number: entry.prNumber,
    head: entry.headSha,
  }))
  await moveBatch(
    db,
    batch,
    {
      state: "testing",
      sha,
      members,
      testingAt: now,
      runningAt: now,
      busyAt: now,
      queued: false,
      error: null,
    },
    now,
    batch.trial
      ? BATCH.trialMessage
      : batch.control
        ? BATCH.testsBase(batch.base)
        : BATCH.tests(
            members.map(({ number }) => number),
            batch.base,
          ),
  )
  return false
}

/** Who is in it is no longer what is tested. */
const differs = (batch: MergeBatch, entries: MergeEntry[]) => {
  const members = membersOf(batch)
  return (
    members.length !== entries.length ||
    members.some(
      ({ number, head }, i) =>
        entries[i]!.prNumber !== number || entries[i]!.headSha !== head,
    )
  )
}

const failingOf = ({ failing }: MergeBatch) =>
  Array.isArray(failing) ? (failing as unknown as ForgeCheckRun[]) : []

/** Keeps what the test said, for whoever is blamed in the end. */
async function keep(
  { db, now }: Place,
  batch: MergeBatch,
  runs: ForgeCheckRun[],
  failing: ForgeCheckRun[],
  base?: ForgeCheckRun[],
): Promise<MergeBatch | null> {
  const sha = batch.sha!
  // A pass that did not finish kept it already.
  if (testedIn(batch).some((test) => test.sha === sha)) return batch
  const failed = failing.map(({ name, url, suiteId }) => ({
    name,
    url,
    suiteId: suiteId ?? null,
  }))
  return moveBatch(db, batch, {}, now, BATCH.tested, {
    sha,
    base: batch.baseSha!,
    members: batch.control ? [] : membersOf(batch),
    failed,
    passed: passedOf(runs),
    ...(base ? { basePassed: passedOf(base) } : {}),
  })
}

/**
 * What failed with this one while its batch was split, and `repeats`: what
 * fails again and again with it, also in batches before, and never without it.
 */
async function seenWith(
  { db }: Place,
  batch: MergeBatch,
  { prNumber, headSha }: MergeEntry,
): Promise<{ seen: SeenRun[]; repeats: SeenRun[] }> {
  const member = { number: prNumber, head: headSha }
  const tests = await testsWith(db, batch, member)
  const all = failedWith(tests, member)
  const now = failedWith(tests.slice(-1), member).map(({ name }) => name)
  return {
    seen: all.filter(({ name }) => now.includes(name)),
    repeats: all.filter(({ seen }) => seen?.repeats),
  }
}

/** Those that repeat with the one left in the batch, and failed in it too. */
async function repeating(
  place: Place,
  batch: MergeBatch,
  entries: MergeEntry[],
): Promise<SeenRun[]> {
  if (entries.length !== 1) return []
  const { repeats } = await seenWith(place, batch, entries[0]!)
  const here = testedIn(batch).filter(
    ({ base, members }) => base === batch.baseSha && members.length > 0,
  )
  return repeats.filter(({ name }) =>
    here.some(({ failed }) => failed.some((run) => run.name === name)),
  )
}

/**
 * What repeats with a change, though its last test does not say so, goes back
 * to it. A test that fails now and then can have passed once without the change
 * by chance: then the base branch is tested by itself first.
 */
async function blameRepeating(
  place: Place,
  batch: MergeBatch,
  entries: MergeEntry[],
  again: SeenRun[],
): Promise<boolean> {
  if (batch.control || !again.some(({ onePass }) => onePass)) {
    return blame(place, batch, entries, again)
  }
  const names = BATCH.keptFailing(again.map(({ name }) => name))
  return testBase(place, batch, again, names)
}

/** The base branch by itself, before `failing` counts against the change. */
async function testBase(
  { db, now }: Place,
  batch: MergeBatch,
  failing: ForgeCheckRun[],
  event: string,
): Promise<boolean> {
  const failed = failing.map(({ name, url, suiteId }) => ({
    name,
    url,
    suiteId: suiteId ?? null,
    state: "failed",
  }))
  return Boolean(
    await moveBatch(
      db,
      batch,
      { state: "building", sha: null, control: true, failing: failed },
      now,
      event,
    ),
  )
}

/**
 * Whether one that kept failing in a batch before has passed only once in this
 * one: a single pass can be chance, also where it was tested with others.
 */
async function passedOnce(
  place: Place,
  batch: MergeBatch,
  entries: MergeEntry[],
): Promise<boolean> {
  const passes = testedIn(batch).filter(({ failed }) => failed.length === 0)
  if (passes.length > 1) return false
  for (const entry of entries) {
    const { repeats } = await seenWith(place, batch, entry)
    if (repeats.length > 0) return true
  }
  return false
}

async function test(
  place: Place,
  batch: MergeBatch,
  entries: MergeEntry[],
): Promise<boolean> {
  const { db, repo, linked, now } = place
  if (!batch.trial) {
    if (differs(batch, entries)) {
      return Boolean(await rebuild(place, batch, BATCH.changed))
    }
    const head = await baseHead(place, batch)
    if (!head) return false
    if (head !== batch.baseSha && movesOf(batch) < MOVES_MAX) {
      return Boolean(await rebuild(place, batch, BATCH.moved(batch.base)))
    }
  }
  const checks = await linked.forge.getChecks(linked.repo, batch.sha!)
  if (!checks.ok) {
    await trouble(place, batch, checks.message)
    return false
  }
  if (batch.trial) {
    const missing = [
      ...new Set([
        ...batch.checks.filter(
          (name) =>
            !checks.runs.some(
              (run) =>
                run.name === name &&
                !run.skipped &&
                !run.queued &&
                !isCut(run, batch.testingAt!),
            ),
        ),
        // Without these no batch would land either.
        ...repo.requiredChecks.filter(
          (name) => !checks.runs.some((run) => run.name === name),
        ),
      ]),
    ]
    if (missing.length === 0) {
      await db.repo.update({
        where: { id: repo.id },
        data: { batchProven: batch.checks },
      })
      await over(place, batch, "proven", BATCH.trialRan(batch.checks))
      return true
    }
    // Others come first, or no machine is free: they can still start.
    const busy = checks.runs.some(isUnderWay)
    const since = (from: Date) => now.getTime() - from.getTime()
    if (
      busy
        ? since(batch.testingAt!) < MAX_QUEUE_MS
        : since(batch.busyAt!) < NO_CHECKS_MS
    ) {
      const change = busy ? { busyAt: now, error: null } : { error: null }
      await moveBatch(db, batch, change, now)
      return false
    }
    const waited =
      busy || checks.runs.some((run) => isCut(run, batch.testingAt!))
    const said = checks.runs.some((run) => run.stopped)
      ? BATCH.trialCancelled
      : waited
        ? BATCH.noMachine
        : BATCH.never(missing, batch.branch)
    await over(place, batch, "stopped", said)
    return true
  }
  const judged = judgeBatch(
    checks.runs,
    {
      slow: batch.checks,
      required: repo.requiredChecks,
      limitMs: repo.checkMinutes * 60_000,
    },
    {
      now,
      testingAt: batch.testingAt!,
      runningAt: batch.runningAt!,
      busyAt: batch.busyAt!,
    },
  )
  switch (judged.state) {
    case "running":
      await moveBatch(
        db,
        batch,
        {
          queued: judged.queued,
          error: null,
          ...(judged.busy ? { busyAt: now } : {}),
          ...(judged.queued ? { runningAt: now } : {}),
        },
        now,
      )
      return false
    case "never": {
      const said = BATCH.never(judged.names, batch.branch)
      await over(place, batch, "stopped", said, { stop: said })
      return true
    }
    case "cut":
      if (countOf(batch, BATCH.cut) < CUTS_MAX - 1) {
        // The same test once more: it was not run.
        return Boolean(await rebuild(place, batch, BATCH.cut, {}))
      }
      if (!judged.waited) {
        await over(place, batch, "stopped", BATCH.cancelled, {
          stop: BATCH.cancelled,
        })
        return true
      }
    // falls through
    case "no_machine":
      await over(place, batch, "stopped", BATCH.noMachine, {
        stop: BATCH.noMachine,
      })
      return true
    case "passed": {
      const kept = await keep(place, batch, checks.runs, [])
      if (!kept) return false
      if (kept.control) return blame(place, kept, entries, failingOf(kept))
      // Passing once does not undo that it fails again and again with this one.
      const again = await repeating(place, kept, entries)
      if (again.length > 0) return blameRepeating(place, kept, entries, again)
      if (await passedOnce(place, kept, entries)) {
        return Boolean(
          await rebuild(place, kept, BATCH.passedOnce, { tries: 1 }),
        )
      }
      return ready(place, kept, entries, checks.runs)
    }
    case "failed":
      return red(place, batch, entries, checks.runs, judged)
  }
}

/** All that ran passed. It lands, unless a required check was left out. */
async function ready(
  place: Place,
  batch: MergeBatch,
  entries: MergeEntry[],
  runs: ForgeCheckRun[],
): Promise<boolean> {
  const { db, repo, linked, now } = place
  const skipped = repo.requiredChecks.filter(
    (name) => !runs.some((run) => run.name === name && !run.skipped),
  )
  const members: ForgeCheckRun[][] = []
  for (const { headSha } of skipped.length > 0 ? entries : []) {
    const own = await linked.forge.getChecks(linked.repo, headSha)
    if (!own.ok) {
      await trouble(place, batch, own.message)
      return false
    }
    members.push(own.runs)
  }
  const names = leftOut(runs, members, skipped)
  if (names.length > 0) {
    const said = BATCH.never(names, batch.branch)
    await over(place, batch, "stopped", said, { stop: said })
    return true
  }
  return Boolean(await moveBatch(db, batch, { state: "landing" }, now))
}

/**
 * The one that fails goes back to its run, with all that failed with it while
 * the batch was split: the last test alone can have failed by chance.
 */
async function blame(
  place: Place,
  batch: MergeBatch,
  entries: MergeEntry[],
  failing: ForgeCheckRun[],
  timedOut = false,
): Promise<boolean> {
  const names = failing.map(({ name }) => name)
  const { seen } = await seenWith(place, batch, entries[0]!)
  const others = seen.filter(({ name }) => !names.includes(name))
  await over(
    place,
    batch,
    "failed",
    BATCH.blamed(entries[0]!.prNumber),
    timedOut
      ? {
          stop: [
            BATCH.timedOut(names, place.repo.checkMinutes),
            ...(others.length > 0 ? [BATCH.failedThere(others)] : []),
          ].join(" "),
          unfinished: true,
        }
      : {
          failed: [
            ...seen,
            // Tested before Kaido kept what each test said.
            ...failing.filter(
              ({ name }) => !seen.some((run) => run.name === name),
            ),
          ].map(({ name, url, suiteId, seen }: SeenRun) => ({
            name,
            url,
            suiteId: suiteId ?? null,
            state: "failed" as const,
            seen,
          })),
        },
  )
  return true
}

/** Nobody's failure: they wait until the base branch is another one. */
async function baseFails(place: Place, batch: MergeBatch): Promise<boolean> {
  await place.db.mergeEntry.updateMany({
    where: { batchId: batch.id },
    data: { redBase: batch.baseSha, redAt: place.now },
  })
  await over(place, batch, "failed", BATCH.baseFails(batch.base))
  return true
}

async function red(
  place: Place,
  current: MergeBatch,
  entries: MergeEntry[],
  runs: ForgeCheckRun[],
  { failing, timedOut }: { failing: ForgeCheckRun[]; timedOut: boolean },
): Promise<boolean> {
  const { linked } = place
  /** The last test says nothing of it. The ones before may. */
  const onBase = async (batch: MergeBatch) => {
    const again = await repeating(place, batch, entries)
    return again.length > 0
      ? blameRepeating(place, batch, entries, again)
      : baseFails(place, batch)
  }
  if (current.control) {
    const batch = await keep(place, current, runs, failing)
    if (!batch) return false
    const own = failingOf(batch).filter(
      ({ name }) => !failing.some((run) => run.name === name),
    )
    return own.length === 0 ? onBase(batch) : blame(place, batch, entries, own)
  }
  const base = await linked.forge.getChecks(linked.repo, current.baseSha!)
  if (!base.ok) {
    await trouble(place, current, base.message)
    return false
  }
  const own = failing.filter(
    ({ name }) => standsAt(base.runs, name) !== "failed",
  )
  const batch = await keep(place, current, runs, own, base.runs)
  if (!batch) return false
  if (own.length === 0) return onBase(batch)
  const names = BATCH.failed(own.map(({ name }) => name))
  if (entries.length > 1) return split(place, batch, entries, names)
  if (batch.tries === 0) {
    return Boolean(
      await rebuild(place, batch, `${BATCH.again}. ${names}`, { tries: 1 }),
    )
  }
  if (
    !timedOut &&
    own.some(({ name }) => standsAt(base.runs, name) === "unknown")
  ) {
    return testBase(place, batch, own, names)
  }
  return blame(place, batch, entries, own, timedOut)
}

async function split(
  place: Place,
  batch: MergeBatch,
  entries: MergeEntry[],
  names: string,
): Promise<boolean> {
  const { db, now } = place
  const middle = Math.ceil(entries.length / 2)
  const done = await db.$transaction(async (tx) => {
    const moved = await moveBatch(
      tx,
      batch,
      { state: "split", outcome: BATCH.split, queued: false, error: null },
      now,
      `${BATCH.split}. ${names}`,
    )
    if (!moved) return null
    for (const [half, part] of [
      entries.slice(0, middle),
      entries.slice(middle),
    ].entries()) {
      const { id } = await tx.mergeBatch.create({
        data: {
          repoId: batch.repoId,
          base: batch.base,
          state: "waiting",
          parentId: batch.id,
          half,
          checks: batch.checks,
          branch: batch.branch,
          createdAt: now,
          updatedAt: now,
        },
      })
      await tx.mergeEntry.updateMany({
        where: { id: { in: part.map((entry) => entry.id) } },
        data: { batchId: id },
      })
    }
    return moved
  })
  if (done) await cleanUp(place, done)
  return done !== null
}

/** With every issue's lock: none can be closed between the look and this. */
async function locked<T>(ids: string[], run: () => Promise<T>): Promise<T> {
  const [first, ...rest] = ids
  return first ? withIssueLock(first, () => locked(rest, run)) : run()
}

async function land(
  place: Place,
  batch: MergeBatch,
  entries: MergeEntry[],
): Promise<boolean> {
  const { db, linked, now } = place
  const { forge, repo } = linked
  const sha = batch.sha!
  // A pass that did not finish may have landed it.
  const left = await forge.commitsSince(repo, batch.base, sha)
  if (!left.ok && left.code !== "TOO_LARGE") {
    await trouble(place, batch, left.message)
    return false
  }
  if (left.ok && left.commits.length === 0) return landed(place, batch)
  if (differs(batch, entries)) {
    return Boolean(await rebuild(place, batch, BATCH.changed))
  }
  let later = false
  for (const entry of entries) {
    const state = await lookAgain(place, entry)
    if (state === "gone") {
      return Boolean(await rebuild(place, batch, BATCH.changed))
    }
    later ||= state === "later"
  }
  if (later) return false
  const head = await baseHead(place, batch)
  if (!head) return false
  if (head !== batch.baseSha) return outrun(place, batch)
  const issues = await db.issue.findMany({
    where: {
      fixRuns: {
        some: { id: { in: entries.flatMap((entry) => entry.fixRunId ?? []) } },
      },
    },
    select: { id: true },
    orderBy: { id: "asc" },
  })
  const ids = issues.map(({ id }) => id)
  const result = await locked(ids, async () => {
    const stopped = await db.issue.count({
      where: {
        id: { in: ids },
        OR: [{ status: "closed" }, { heldAt: { not: null } }],
      },
    })
    // The next look leaves it to a person, or takes it out.
    if (stopped > 0) return null
    // Taken out or stopped since: nothing lands.
    const claimed = await moveBatch(db, batch, {}, now)
    if (!claimed) return null
    batch = claimed
    return forge.advanceBranch(repo, batch.base, sha, {
      workflows: entries.some((entry) => entry.workflows),
    })
  })
  if (!result) return false
  if (result.ok) return landed(place, batch)
  if (transient(result.code)) {
    await trouble(place, batch, result.message)
    return false
  }
  const newest = await baseHead(place, batch)
  if (!newest) return false
  if (newest !== batch.baseSha) return outrun(place, batch)
  const said = BATCH.refused(batch.base)
  await over(place, batch, "stopped", said, { stop: said })
  return true
}

async function landed(place: Place, batch: MergeBatch): Promise<boolean> {
  const { db, repo, now } = place
  const members = membersOf(batch)
  const said = BATCH.landed(members.map(({ number }) => number))
  for (const { number, head } of members) {
    const at = { repoId: repo.id, prNumber: number, headSha: head }
    const pull = await db.pullRun.findFirst({
      where: { ...at, activeKey: { not: null } },
    })
    if (pull) await landedPull(db, pull, said, now)
    const fix = await db.fixRun.findFirst({
      where: { ...at, state: "waiting_ci" },
    })
    if (fix) await landedFix(db, fix, said, now)
  }
  await db.mergeEntry.deleteMany({ where: { batchId: batch.id } })
  await over(place, batch, "landed", said)
  return true
}

/** The next batch: a half that waits, or whatever is ready by now. */
async function next(place: Place, base: string): Promise<MergeBatch | null> {
  const { db, repo, linked, now } = place
  const activeKey = batchKey(repo.id, base)
  const half = await db.mergeBatch.findFirst({
    where: { repoId: repo.id, base, state: "waiting" },
    orderBy: [{ createdAt: "asc" }, { half: "asc" }, { id: "asc" }],
  })
  if (half) return moveBatch(db, half, { activeKey, state: "building" }, now)
  if (!repo.batching) return null
  const line = await db.mergeEntry.findMany({
    where: {
      repoId: repo.id,
      base,
      batchId: null,
      verdict: { equals: Prisma.DbNull },
    },
    orderBy: [{ readyAt: "asc" }, { prNumber: "asc" }],
  })
  if (line.length === 0) return null
  const head = await linked.forge.getBranch(linked.repo, base)
  if (!head.ok || !head.branch) return null
  const { sha } = head.branch
  const chosen: MergeEntry[] = []
  for (const entry of line) {
    if (chosen.length >= repo.batchMax) break
    if (
      entry.redBase === sha &&
      now.getTime() - (entry.redAt ?? now).getTime() < RED_BASE_MS
    ) {
      continue
    }
    if (
      chosen.length > 0 &&
      (entry.alone ||
        chosen.some((one) =>
          one.files.some((file) => entry.files.includes(file)),
        ))
    ) {
      continue
    }
    if ((await lookAgain(place, entry)) !== "ready") continue
    chosen.push(entry)
    if (entry.alone) break
  }
  if (chosen.length === 0) return null
  return db.$transaction(async (tx) => {
    const batch = await tx.mergeBatch.create({
      data: {
        repoId: repo.id,
        base,
        activeKey,
        state: "building",
        checks: repo.slowChecks,
        branch: branchFor(base),
        createdAt: now,
        updatedAt: now,
      },
    })
    for (const [position, entry] of chosen.entries()) {
      await tx.mergeEntry.updateMany({
        where: { id: entry.id },
        data: { batchId: batch.id, position },
      })
    }
    return batch
  })
}

async function work(place: Place, batch: MergeBatch): Promise<boolean> {
  const entries = await entriesOf(place.db, batch.id)
  if (batch.state === "landing") return land(place, batch, entries)
  if (!batch.trial && entries.length === 0) {
    await over(place, batch, "stopped", BATCH.empty)
    return true
  }
  return batch.state === "building"
    ? build(place, batch)
    : test(place, batch, entries)
}

async function passRepo(db: Db, repo: Repo, now: Date): Promise<void> {
  const linked = await forgeFor(db, repo.id)
  if (!linked.ok) return
  const place = { db, repo, linked, now }
  if (!repo.batching) {
    const left = await db.mergeBatch.findMany({
      where: {
        repoId: repo.id,
        trial: false,
        // One that is landing may have landed already.
        state: { in: ["waiting", "building", "testing"] },
      },
    })
    for (const batch of left) {
      await over(place, batch, "stopped", BATCH.turnedOff)
    }
    // Their runs go on as without batches.
    await db.mergeEntry.deleteMany({
      where: { repoId: repo.id, batchId: null },
    })
  }
  await sweep(db, {
    repoId: repo.id,
    OR: [{ batchId: null }, { batch: { state: { not: "landing" } } }],
  })
  await cleanUpOld(place)
  const under = { repoId: repo.id, state: { in: UNDER_WAY } }
  const bases = new Set(
    [
      ...(await db.mergeBatch.findMany({ where: under })),
      ...(await db.mergeEntry.findMany({ where: { repoId: repo.id } })),
    ].map(({ base }) => base),
  )
  for (const base of bases) {
    const activeKey = batchKey(repo.id, base)
    for (let steps = 0; steps < STEPS_MAX; steps++) {
      const active = await db.mergeBatch.findUnique({ where: { activeKey } })
      const batch = active ?? (await next(place, base))
      if (!isActive(batch) || !(await work(place, batch))) break
    }
  }
}

/** Once a minute, after the runs had their look (lib/core/fix/tick.ts). */
export async function passBatches(db: Db, now: Date): Promise<void> {
  const repos = await db.repo.findMany({
    where: {
      OR: [
        { batching: true },
        { mergeEntries: { some: {} } },
        {
          mergeBatches: {
            some: { OR: [{ state: { in: UNDER_WAY } }, { cleaned: false }] },
          },
        },
      ],
    },
  })
  for (const repo of repos) {
    try {
      await passRepo(db, repo, now)
    } catch (error) {
      console.error(
        "[batches] pass failed",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}
