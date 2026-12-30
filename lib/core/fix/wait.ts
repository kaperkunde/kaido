import { MAX_WAIT_MS } from "@/lib/core/fix/waits"
import { WAIT_MARK } from "@/lib/core/fix/waits"
import { forgeFor } from "@/lib/core/forge"
import { readPackageName } from "@/lib/core/repos/npm"
import type { Db } from "@/lib/db"
import type { FixRun, WaitUntil } from "@/lib/generated/prisma/client"
import { WAIT } from "@/lib/strings/fix"

import { keepEnd, NOTE_MAX, plain } from "./abandon"
import { waitForHanded } from "./pull-wait"
import { settle } from "./settle"
import { ACTIVE_STATES, isFinal } from "./states"
import { move } from "./store"

/**
 * A fix that waits for another one in its repository. Its session says so in
 * its last message; only the issue's number and the word after it have an
 * effect. The run gives its place away and goes on by itself. Nobody waits for
 * a run that waits, and one job per repository handles these in turn, so no
 * circle can form.
 */

const FIRST_LINE = /^KAIDO-WAIT: #?(\d{1,9}) (merged|pull_request)[ \t]*$/
const PULL_LINE = /^KAIDO-WAIT: pull request #?(\d{1,9})[ \t]*$/
const TOOL_LINE = /^KAIDO-WAIT: (tools|access)[ \t]*$/
const ISSUE_LINE = /^KAIDO-WAIT: (kaido )?#?(\d{1,9}) live(?: in (\S+))?[ \t]*$/

/** A run waits at most this often, and once for each issue. */
export const MAX_WAITS = 2
/** Then it goes on without the other one. */
/** Between two looks at a pull request that a person has to merge. */
const LOOK_EVERY_MS = 10 * 60_000

/** For another fix in the repository. */
export type FixWait = { issueNumber: number; until: WaitUntil; note: string }
/** For any issue, until it is solved and live (`issue-wait.ts`). */
export type IssueWait = {
  issueNumber: number
  until: "live"
  /** It is one of the app for problems with Kaido. */
  kaido: boolean
  /** The npm package it needs a new version of (`release.ts`). */
  package: string | null
  note: string
}
/** For a pull request of the repository, whoever opened it (`pull-wait.ts`). */
export type PullWait = { pull: number; until: "settled"; note: string }
/**
 * For the answers about its tool calls, or about what else it asked for, such
 * as a repository (`tool-wait.ts`).
 */
export type ToolWait = { until: "answered"; access: boolean; note: string }
export type Wait = FixWait | IssueWait | PullWait | ToolWait

/** What a task says about waiting, for the issues that can be waited for. */
export function waitRules(issues: number[], trusted: boolean): string {
  const names = issues.join(", ")
  return [
    "- Other fixes here run at the same time. Working on the same file is no reason to wait: clashes are solved afterwards. Wait for another fix only when yours depends on it: it has the same cause, it changes an interface or schema you need, or it rewrites the very code you must change.",
    "  Decide that once you know the cause and before you change anything. Then push nothing and make your last message exactly this, with nothing before it and no code block:",
    `  ${WAIT_MARK} <Kaido issue number> merged`,
    "  <why, and what you found so far>",
    ...(trusted
      ? []
      : [
          "  With pull_request in place of merged, you go on as soon as it has a pull request, and build on that.",
        ]),
    `  You can wait for: ${names}. This session goes on by itself when the wait is over.`,
  ].join("\n")
}

/** What a task says about waiting for an issue, whoever fixes it and where. */
export const ISSUE_WAIT_RULES = [
  "- Your change may be of no use before another Kaido issue is fixed and live, also one of another app or repository. If you know its number, wait for it and ask nobody. A report that says so is not enough: check that yours depends on it. Do that before you change anything. Then push nothing and make your last message exactly this, with nothing before it and no code block:",
  `  ${WAIT_MARK} <Kaido issue number> live`,
  "  <why, and what you found so far>",
  "  For an issue about Kaido itself, which gave you this task, write kaido before the number. This session goes on by itself when the wait is over.",
  "  If you need it in a new version of a package, write `live in <npm name>`, also if it is merged: Kaido waits for npm. Ask nobody to publish it.",
].join("\n")

/** What a task says about a pull request that is there already. */
export const PULL_WAIT_RULES = [
  "- An open pull request of this repository can already make the change your issue needs, or one that yours is of no use without. Check that in its code: its title, or a report that says so, is not enough. Then do not make that change a second time, and do not end with needs_person to have it merged or its checks watched: Kaido watches it, and shows it to a person once it needs one. Decide that before you change anything. Then push nothing and make your last message exactly this, with nothing before it and no code block:",
  `  ${WAIT_MARK} pull request <its number at the forge, not a Kaido issue number>`,
  "  <why, and what you found so far>",
  "  This session goes on by itself when it is merged or closed.",
].join("\n")

/** What the session's last message waits for, or null. */
export function readWait(message: string | undefined): Wait | null {
  if (!message) return null
  const [first = "", ...rest] = message.trim().split(/\r\n?|\n|\u2028|\u2029/)
  const note = keepEnd(plain(rest), NOTE_MAX) || WAIT.noReason
  const issue = ISSUE_LINE.exec(first)
  if (issue) {
    return {
      issueNumber: Number(issue[2]),
      until: "live",
      kaido: issue[1] !== undefined,
      package: readPackageName(issue[3]),
      note,
    }
  }
  const pull = PULL_LINE.exec(first)
  if (pull) return { pull: Number(pull[1]), until: "settled", note }
  const answer = TOOL_LINE.exec(first)
  if (answer) {
    return { until: "answered", access: answer[1] === "access", note }
  }
  const found = FIRST_LINE.exec(first)
  if (!found) return null
  return {
    issueNumber: Number(found[1]),
    until: found[2] as WaitUntil,
    note,
  }
}

/** The branch a run's change ends up in by itself or by a person's merge. */
function landsIn(run: FixRun): string | null {
  if (run.strategy === "branch_only") return null
  return run.strategy === "merge_dev" ? run.targetBranch : run.baseBranch
}

const hasPull = (run: FixRun) =>
  run.prNumber !== null &&
  run.branch !== null &&
  ["pr_open", "waiting_ci", "waiting_outside"].includes(run.state)

/** Whether nothing is left to wait for, whatever became of the other run. */
export function waitIsOver(target: FixRun | null, until: WaitUntil): boolean {
  return (
    !target ||
    isFinal(target.state) ||
    target.state === "paused" ||
    // It waits itself. One that is only held until a merge is ready.
    (target.state === "queued" &&
      (target.waitingForId !== null ||
        target.waitingForIssueId !== null ||
        target.waitingForPull !== null ||
        target.waitingForTools)) ||
    (target.state === "waiting_outside" && target.prNumber === null) ||
    (until === "pull_request" && hasPull(target))
  )
}

/** Whether `run` may wait for `target` at all. */
const fits = (run: FixRun, target: FixRun) =>
  target.repoId === run.repoId &&
  target.issueId !== run.issueId &&
  !target.reproduceOnly &&
  landsIn(target) === run.baseBranch

async function issuesWaitedFor(db: Db, run: FixRun): Promise<Set<string>> {
  const rows = await db.fixRun.findMany({
    where: { id: { in: run.waitedFor } },
    select: { issueId: true },
  })
  return new Set(rows.map((row) => row.issueId))
}

/** Of these runs, the ones it may still wait for. */
export async function waitableFor<Row extends FixRun>(
  db: Db,
  run: FixRun,
  others: Row[],
): Promise<Row[]> {
  if (run.waitedFor.length >= MAX_WAITS) return []
  const before = await issuesWaitedFor(db, run)
  return others.filter(
    (other) =>
      fits(run, other) &&
      !before.has(other.issueId) &&
      !waitIsOver(other, "merged"),
  )
}

/** The run a session's words mean, or null when it may not wait for it. */
export async function waitTarget(
  db: Db,
  run: FixRun,
  wait: FixWait,
): Promise<FixRun | null> {
  if (run.waitedFor.length >= MAX_WAITS) return null
  // What is merged on trust never stands on somebody else's unmerged code. And
  // work holds at most one other pull request: Kaido follows only that one.
  if (
    wait.until === "pull_request" &&
    (run.trustedPerson !== null || run.buildsOnSha !== null)
  ) {
    return null
  }
  const rows = await db.fixRun.findMany({
    where: {
      repoId: run.repoId,
      reproduceOnly: false,
      issue: { orgId: run.orgId, number: wait.issueNumber },
    },
    orderBy: { number: "desc" },
    take: 20,
  })
  const target =
    rows.find((row) => ACTIVE_STATES.includes(row.state)) ?? rows[0]
  if (!target || !fits(run, target)) return null
  return (await issuesWaitedFor(db, run)).has(target.issueId) ? null : target
}

/** How the wait of a run ended, as things are now. */
export async function afterWait(
  db: Db,
  run: FixRun,
): Promise<{ kind: "merged" | "pull_request" | "alone"; target?: FixRun }> {
  const id = run.waitUntil ? run.waitedFor.at(-1) : undefined
  const target = id ? await db.fixRun.findUnique({ where: { id } }) : null
  if (target?.state === "merged") return { kind: "merged", target }
  return target && run.waitUntil === "pull_request" && hasPull(target)
    ? { kind: "pull_request", target }
    : { kind: "alone" }
}

/** What has become of the pull request a run's work contains. */
export async function firstPull(
  db: Db,
  run: FixRun,
): Promise<
  | { ok: true; state: "merged" | "open" | "closed" }
  | { ok: false; message: string }
> {
  const first = run.buildsOnId
    ? await db.fixRun.findUnique({ where: { id: run.buildsOnId } })
    : null
  if (first?.state === "merged") return { ok: true, state: "merged" }
  if (!first) return { ok: true, state: "closed" }
  if (!isFinal(first.state)) return { ok: true, state: "open" }
  if (first.state !== "pr_for_human" || !first.prNumber) {
    return { ok: true, state: "closed" }
  }
  // Kaido does not follow that one: a person merges or closes it.
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return linked
  const found = await linked.forge.getPullRequest(linked.repo, first.prNumber)
  if (!found.ok) return found
  const { merged, state } = found.pullRequest
  return { ok: true, state: merged ? "merged" : state }
}

/** Ends the waits in a repository that are over: those runs are next. */
export async function endWaits(
  db: Db,
  repoId: string,
  now: Date,
): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: { repoId, waitingForId: { not: null } },
    orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    include: {
      issue: { select: { status: true } },
      waitingFor: { include: { issue: { select: { number: true } } } },
    },
  })
  for (const { issue, waitingFor, ...run } of runs) {
    if (issue.status === "closed") {
      const ended = await move(
        db,
        run,
        { state: "cancelled", waitingForId: null, outcome: WAIT.issueClosed },
        now,
        "Cancelled",
        WAIT.issueClosed,
      )
      if (ended) await settle(db, ended)
      continue
    }
    const number = waitingFor!.issue.number
    if (run.state !== "queued") {
      const byPerson = waitingFor!.state === "pr_for_human"
      if (byPerson && now.getTime() - +run.updatedAt < LOOK_EVERY_MS) continue
      const first = await firstPull(db, run)
      if (!first.ok || first.state === "open") {
        if (byPerson) await move(db, run, {}, now)
        continue
      }
      await move(
        db,
        run,
        { waitingForId: null, waitingSince: null },
        now,
        WAIT.over,
        first.state === "merged" ? WAIT.merged(number) : WAIT.closed(number),
      )
      continue
    }
    const until = run.waitUntil ?? "merged"
    const note = run.waitNote ?? WAIT.noReason
    if (await waitForHanded(db, run, waitingFor!, { until, note }, now)) {
      continue
    }
    const over = waitIsOver(waitingFor, until)
    const long =
      now.getTime() - (run.waitingSince ?? now).getTime() >= MAX_WAIT_MS
    if (!over && !long) continue
    const { kind } = await afterWait(db, run)
    await move(
      db,
      run,
      { waitingForId: null },
      now,
      WAIT.over,
      kind === "merged"
        ? WAIT.merged(number)
        : kind === "pull_request"
          ? WAIT.hasPull(number)
          : over
            ? WAIT.without(number)
            : WAIT.tooLong(number),
    )
  }
}
