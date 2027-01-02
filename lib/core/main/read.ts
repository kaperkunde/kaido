import type { ForgeAdapter, ForgeBranchRun } from "@/lib/core/contracts/forge"
import { scrub } from "@/lib/core/fix/scrub"
import { upTo } from "@/lib/core/fix/cut"
import { forgeFor } from "@/lib/core/forge"
import { clean } from "@/lib/core/pulls/snapshot"
import type { Db } from "@/lib/db"
import {
  Prisma,
  type MainBranchCheck,
  type MainBranchRead,
  type Repo,
} from "@/lib/generated/prisma/client"
import { MAIN, MAIN_ISSUE } from "@/lib/strings/main"

import { nextState, storedRun, type CheckState } from "./checks"
import { closeMainIssue, followCheck } from "./issue"

/**
 * Reads what ran on each GitHub repository's main branch: the default one, and
 * the branch fixes are merged into where that is another. The screens only read
 * what is stored. Not every App is told that a run ended, so it is read often
 * while something fails or runs.
 */

const MINUTE = 60_000
const FRESH_MS = 5 * MINUTE
/** While something fails or runs. So a pass is seen within 3 minutes. */
const UNSETTLED_MS = 2 * MINUTE
/** After a failed read: a refusing forge is left alone. */
const ERROR_MS = 10 * MINUTE
const PER_TICK = 24
const AT_ONCE = 4
/** Runs that left the newest commits and are asked after by their id. */
const AGAIN_MAX = 50
const OUTPUT_MAX = 2000

type Row = Repo & {
  mainBranchRead: MainBranchRead | null
  mainBranchChecks: MainBranchCheck[]
}

/**
 * A merge was delivered, or checks that finished on `branches`: the next pass
 * reads it, if one of those is watched.
 */
export async function markMainStale(
  db: Db,
  repoId: string,
  now: Date,
  branches?: string[],
): Promise<void> {
  await db.mainBranchRead.updateMany({
    where: {
      repoId,
      ...(branches && {
        repo: { mainBranchChecks: { some: { branch: { in: branches } } } },
      }),
    },
    data: { staleAt: now },
  })
}

function isDue({ mainBranchRead: row, mainBranchChecks }: Row, now: Date) {
  if (!row?.triedAt) return true
  const age = now.getTime() - row.triedAt.getTime()
  if (row.error) return age >= ERROR_MS
  if (row.staleAt && row.staleAt > row.triedAt) return true
  const unsettled = mainBranchChecks.some(
    (check) => check.state !== "passing" || check.running,
  )
  return age >= (unsettled ? UNSETTLED_MS : FRESH_MS)
}

/** Takes the read for this pass, so two passes do not both ask the forge. */
async function claim(db: Db, repo: Row, now: Date): Promise<boolean> {
  await db.mainBranchRead.createMany({
    data: { repoId: repo.id },
    skipDuplicates: true,
  })
  const taken = await db.mainBranchRead.updateMany({
    where: {
      repoId: repo.id,
      triedAt: repo.mainBranchRead?.triedAt ?? null,
    },
    data: { triedAt: now },
  })
  return taken.count === 1
}

const stateOf = (row: MainBranchCheck): CheckState | null => {
  const latest = storedRun(row.latest)
  return latest ? { ...row, latest, first: storedRun(row.first) } : null
}

/** What the App may read of why it failed. Nothing is no reason to stop. */
async function why(
  forge: ForgeAdapter,
  repo: string,
  state: CheckState,
): Promise<{ step: string | null; output: string | null; setup: boolean }> {
  const found = state.suiteId
    ? await forge.describeFailure(
        repo,
        state.suiteId,
        state.workflow ? null : state.name,
      )
    : null
  if (!found?.ok) return { step: null, output: null, setup: false }
  // Line by line, so that the breaks stay. The errors come first.
  const output = upTo(
    scrub(
      (found.output ?? "")
        .split(/\r?\n/)
        .map((line) => clean(line, 1000))
        .filter(Boolean)
        .join("\n"),
    ),
    OUTPUT_MAX,
  )
  return {
    step: found.step ? clean(found.step, 200) : null,
    output: output || null,
    setup: found.setup === true,
  }
}

async function save(
  db: Db,
  forge: ForgeAdapter,
  repo: Repo,
  branch: string,
  before: MainBranchCheck | undefined,
  state: CheckState,
): Promise<MainBranchCheck> {
  const was = before && storedRun(before.latest)
  const changed =
    before?.state !== state.state ||
    before.suiteId !== state.suiteId ||
    was?.finishedAt !== state.latest.finishedAt
  const { setup, ...told } =
    state.state === "failing" && changed
      ? await why(forge, repo.fullName, state)
      : { setup: state.state === "failing" && was?.setup === true }
  const data = {
    name: state.name,
    workflow: state.workflow,
    state: state.state,
    running: state.running,
    suiteId: state.suiteId,
    latest: { ...state.latest, ...(setup && { setup }) },
    first: state.first ?? Prisma.DbNull,
    ...(state.state !== "failing" ? { step: null, output: null } : told),
  }
  const key = { repoId: repo.id, branch, key: state.key }
  return db.mainBranchCheck.upsert({
    where: { repoId_branch_key: key },
    create: { ...key, ...data },
    update: data,
  })
}

/** Gone from the branch: its issue closes first, so none is left behind. */
async function drop(db: Db, row: MainBranchCheck, now: Date): Promise<void> {
  if (
    row.issueId &&
    !(await closeMainIssue(db, row.issueId, MAIN_ISSUE.gone, now))
  ) {
    return
  }
  await db.mainBranchCheck.deleteMany({ where: { id: row.id } })
}

async function readRepo(db: Db, repo: Row, now: Date): Promise<void> {
  const answered = (data: { readAt?: Date; error: string | null }) =>
    db.mainBranchRead.updateMany({ where: { repoId: repo.id }, data })
  try {
    const found = await forgeFor(db, repo.id)
    const stored = [...repo.mainBranchChecks].sort(
      (a, b) => Number(a.state === "passing") - Number(b.state === "passing"),
    )
    const again = [...new Set(stored.flatMap((row) => row.suiteId ?? []))]
    const read = found.ok
      ? await found.forge.readBranchRuns(found.repo, {
          second: repo.targetBranch,
          again: again.slice(0, AGAIN_MAX),
        })
      : found
    if (!found.ok || !read.ok) {
      await answered({ error: read.ok ? MAIN.unreadable : read.message })
      return
    }
    const missing = new Set(read.missing)
    const rows: MainBranchCheck[] = []
    const kept = new Set<string>()
    for (const { name: branch, runs } of read.branches) {
      const mine = stored.filter((row) => row.branch === branch)
      const byKey = new Map<string, ForgeBranchRun[]>()
      for (const row of mine) byKey.set(row.key, [])
      for (const run of runs) {
        byKey.set(run.key, [...(byKey.get(run.key) ?? []), run])
      }
      for (const [key, given] of byKey) {
        const before = mine.find((row) => row.key === key)
        // The run that decided it, when it has left the newest commits.
        const old = read.again.filter(
          (run) =>
            run.key === key &&
            run.suiteId === before?.suiteId &&
            !given.some((row) => row.suiteId === run.suiteId),
        )
        const state = nextState(
          before ? stateOf(before) : null,
          [...given, ...old],
          { missing, now },
        )
        if (!state) continue
        const row = await save(db, found.forge, repo, branch, before, state)
        kept.add(row.id)
        rows.push(row)
      }
    }
    await answered({ readAt: now, error: null })
    for (const row of stored) if (!kept.has(row.id)) await drop(db, row, now)
    for (const row of rows) await followCheck(db, repo, row, now)
  } catch (error) {
    // Only the class of error: a message may carry a title.
    console.error(
      "[main] read failed",
      error instanceof Error ? error.name : "error",
    )
    await answered({ error: MAIN.unreadable })
  }
}

/** Once a minute: reads what is due, the longest waiting first. */
export async function tick(db: Db, now: Date): Promise<string> {
  const repos = await db.repo.findMany({
    where: { connection: { provider: "github" } },
    include: { mainBranchRead: true, mainBranchChecks: true },
  })
  const tried = (repo: Row) => repo.mainBranchRead?.triedAt?.getTime() ?? 0
  const due = repos
    .filter((repo) => isDue(repo, now))
    .sort((a, b) => tried(a) - tried(b))
    .slice(0, PER_TICK)
  let read = 0
  const worker = async () => {
    for (let repo = due.shift(); repo; repo = due.shift()) {
      if (!(await claim(db, repo, now))) continue
      await readRepo(db, repo, now)
      read++
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return read === 0 ? "idle" : `read ${read}`
}
