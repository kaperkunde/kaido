import { fail, ok, type Result } from "@kaperkunde/next-kit"
import picomatch from "picomatch"

import type {
  ForgeAdapter,
  ForgeCheckRun,
  ForgePullRequestState,
  RepoName,
} from "@/lib/core/contracts/forge"
import type { FixerPoll } from "@/lib/core/contracts/fixer"
import { readAbandon } from "@/lib/core/fix/abandon"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import { getFixer } from "@/lib/core/fix/fixer"
import {
  CI_SETTLE_MS,
  CI_TIMEOUT_MS,
  judgeChecks,
  MAX_ATTEMPTS,
  NO_SESSION,
  SESSION_TIMEOUT_MS,
  UNHEARD_MS,
} from "@/lib/core/fix/machine"
import {
  endedOnLimit,
  limitInError,
  recordedLimit,
  saysLimit,
  wentOnAlone,
} from "@/lib/core/fix/limit"
import { readNote } from "@/lib/core/fix/note"
import { wakeRepo } from "@/lib/core/fix/queue"
import { EXTRA_BRANCH_PREFIX } from "@/lib/core/fix/task"
import { eventAt, timelineOf } from "@/lib/core/fix/store"
import {
  confirmLimit,
  noteLimit,
  noteRefusal,
  PROOF_MS,
  sessionWorks,
  type MetLimit,
} from "@/lib/core/fix/usage"
import { pullRequestMerged } from "@/lib/core/fix/hooks"
import { forgeFor } from "@/lib/core/forge"
import { readsForPull } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type {
  PullRun,
  PullRunState,
  PullVerdict,
  Repo,
} from "@/lib/generated/prisma/client"
import { LIMIT, RESUME } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import { PROTECTED_WORKFLOWS } from "@/lib/strings/trust"
import { JUDGE, PULL_RUN } from "@/lib/strings/pulls"

import { sharedHead } from "./care"
import { fixClaim } from "./claims"
import { markPullsStale } from "./read"
import { ownFixRun, readVerdict, staysWith, type Said } from "./judge"
import { appRules, effectiveRule } from "./rule"
import { isOver, movePull } from "./store"
import { buildPullTask, readLeft } from "./task"

/**
 * One step of one run on an open pull request. The session commits on a branch
 * of its own; Kaido looks at what it did and then fast-forwards the pull
 * request's branch to it, so nothing reaches that branch unchecked, nothing is
 * rewritten, and a push by anybody else in between is seen.
 */

const MINUTE = 60_000
/** How long the forge may keep refusing a step. */
const FORGE_TIMEOUT_MS = 60 * MINUTE
const FORGE_WAIT = "Waiting for the forge"

type Linked = { forge: ForgeAdapter; repo: RepoName }

const DAY = 24 * 60 * MINUTE

async function archive(run: Pick<PullRun, "sessionId">) {
  if (run.sessionId) await getFixer().archive(run.sessionId)
}

/** The run is over. */
async function end(
  db: Db,
  run: PullRun,
  now: Date,
  state: PullRunState,
  said: string,
  extra: {
    note?: string | null
    detail?: string
    missingChecks?: string[]
    verdict?: PullVerdict
    reason?: string
  } = {},
): Promise<PullRun | null> {
  // Somebody waits for a merge: say that there was none.
  const outcome =
    run.merge && state !== "merged" ? PULL_RUN.notMerged(said) : said
  const done = await movePull(
    db,
    run,
    {
      state,
      outcome,
      blockedOn: null,
      error: null,
      ...(extra.note === undefined ? {} : { note: extra.note }),
      missingChecks: extra.missingChecks,
      verdict: extra.verdict,
      reason: extra.reason,
    },
    now,
    PULL_RUN.state[state],
    extra.detail ?? outcome,
  )
  if (done) {
    await archive(done)
    await wakeRepo(db, done.repoId, "pull request run over")
  }
  return done
}

/** The forge would not answer: wait, and in the end give up. */
async function forgeTrouble(db: Db, run: PullRun, now: Date, message: string) {
  const since =
    timelineOf(run).at(-1)?.event === FORGE_WAIT
      ? eventAt(run, FORGE_WAIT)
      : null
  if (since && now.getTime() - since.getTime() > FORGE_TIMEOUT_MS) {
    await end(db, run, now, "failed", message)
    return
  }
  await movePull(
    db,
    run,
    { error: message },
    now,
    since ? undefined : FORGE_WAIT,
    message,
  )
}

/** The pull request as it is now, and its branch's head. */
export async function look(db: Db, run: Pick<PullRun, "repoId" | "prNumber">) {
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return linked
  const found = await linked.forge.getPullRequest(linked.repo, run.prNumber)
  if (!found.ok) return found
  const pr = found.pullRequest
  // The branch itself: a pull request's head can lag a push by a moment.
  const branch = pr.ownBranch
    ? await linked.forge.getBranch(linked.repo, pr.head)
    : null
  if (branch && !branch.ok) return branch
  const sha = branch ? (branch.branch?.sha ?? null) : pr.headSha
  return { ok: true as const, linked, pr, sha }
}

/** Why the run no longer fits its pull request, or null. */
export function changed(
  pr: ForgePullRequestState,
  sha: string | null,
  run: Pick<PullRun, "headRef" | "baseRef">,
  expected: string,
): string | null {
  if (pr.state === "closed") return PULL_RUN.closed
  if (pr.draft) return PULL_RUN.draft
  if (pr.base !== run.baseRef) return PULL_RUN.rebased
  if (pr.head !== run.headRef || sha !== expected) return PULL_RUN.pushed
  return null
}

/** The names and links of the checks that failed on a commit. */
async function failingOn(linked: Linked, sha: string) {
  const checks = await linked.forge.getChecks(linked.repo, sha)
  return checks.ok
    ? {
        ok: true as const,
        runs: checks.runs,
        failing: checks.runs.filter((check) => check.state === "failed"),
      }
    : checks
}

const protectedFor = (repo: Repo) => [
  // A session that reads public words never changes what runs the checks.
  ...new Set([...repo.protectedPaths, PROTECTED_WORKFLOWS]),
]

/**
 * Why Kaido may not merge or close this one without a person, or null. Asked
 * before a session judges it and again right before the verdict is carried out,
 * whatever that verdict says.
 */
async function whyPerson(
  db: Db,
  run: PullRun,
  linked: Linked,
): Promise<Result<{ why: string | null }>> {
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    include: { org: { select: { pullCare: true, pullJudge: true } } },
  })
  if (!repo.fixingEnabled) return ok({ why: PULL_RUN.fixingOff })
  if (!repo.org.pullCare || !repo.org.pullJudge) return ok({ why: JUDGE.off })
  const fix = await ownFixRun(db, repo.id, {
    number: run.prNumber,
    head: run.headRef,
  })
  if (fix) return ok({ why: JUDGE.ownFix(fix.number) })
  const listed = await linked.forge.listOpenPullRequests(linked.repo)
  if (!listed.ok) return listed
  const pull = listed.pullRequests.find((row) => row.number === run.prNumber)
  if (!pull) return ok({ why: JUDGE.unseen })
  const stays = staysWith(pull)
  if (stays) return ok({ why: stays })
  if (sharedHead(run.headRef, repo, listed)) {
    return ok({ why: PULL_RUN.shared })
  }
  const diff = await linked.forge.compare(linked.repo, run.baseRef, run.headSha)
  if (!diff.ok) {
    return diff.code === "TOO_LARGE"
      ? ok({ why: JUDGE.tooLarge })
      : fail(diff.code, diff.message)
  }
  const isProtected = picomatch(protectedFor(repo), { dot: true })
  const hit = diff.files.filter((file) => isProtected(file))
  return ok({
    why: hit.length > 0 ? JUDGE.protected(oneLine(hit.join(", "))) : null,
  })
}

/** Closes what was judged out of date, unless it is a person's after all. */
async function closePull(
  db: Db,
  run: PullRun,
  linked: Linked,
  { reason, note }: Said,
  now: Date,
): Promise<void> {
  const said = { note, reason, verdict: "close" as const }
  const checks = await failingOn(linked, run.headSha)
  if (!checks.ok) return forgeTrouble(db, run, now, checks.message)
  const may = await whyPerson(db, run, linked)
  if (!may.ok) return forgeTrouble(db, run, now, may.message)
  const why = may.why ?? (checks.failing.length > 0 ? JUDGE.red : null)
  if (why) {
    await end(db, run, now, "stopped", JUDGE.notClosed(why), said)
    return
  }
  // The last look before it: a stop or another write wins over it.
  const held = await movePull(db, run, {}, now)
  if (!held) return
  const closed = await linked.forge.closeIssue(linked.repo, run.prNumber)
  if (!closed.ok) {
    if (closed.code === "UNAVAILABLE" || closed.code === "RATE_LIMITED") {
      return forgeTrouble(db, held, now, closed.message)
    }
    const refused = JUDGE.refusedClose(closed.message)
    await end(db, held, now, "stopped", refused, said)
    return
  }
  await end(db, held, now, "closed", JUDGE.closed, { ...said, detail: reason })
  await markPullsStale(db, run.repoId, now)
  // It is closed either way: a comment that fails changes nothing.
  await linked.forge.commentOnIssue(linked.repo, run.prNumber, JUDGE.comment)
}

/** A branch a session may have pushed: never one of the pull request's. */
function usableBranch(
  branch: string | undefined,
  run: PullRun,
  repo: Repo,
): string | null {
  return branch &&
    /^[\w][\w./-]{0,199}$/.test(branch) &&
    !branch.includes("..") &&
    !branch.toLowerCase().startsWith(EXTRA_BRANCH_PREFIX) &&
    ![run.headRef, run.baseRef, repo.baseBranch, repo.targetBranch].includes(
      branch,
    )
    ? branch
    : null
}

/** Refused for the usage limit: the run is where it was, no try used up. */
async function notTaken(db: Db, run: PullRun, before: PullRun, now: Date) {
  const said = timelineOf(run).at(-1)?.event === LIMIT.refused
  await movePull(
    db,
    run,
    {
      state: before.state,
      attempts: before.attempts,
      limitedAt: before.limitedAt,
      error: null,
    },
    now,
    said ? undefined : LIMIT.refused,
    LIMIT.refusedDetail,
  )
}

/** The session stopped on the usage limit: it goes on when that has reset. */
async function hold(db: Db, run: PullRun, now: Date, limit: MetLimit) {
  await noteLimit(db, limit, run.startedAt, now)
  await movePull(
    db,
    run,
    { state: "queued", limitedAt: now, blockedOn: null, error: null },
    now,
    LIMIT.stopped,
    LIMIT.stoppedDetail,
  )
}

/** The same session goes on, or a new one starts when it is lost. */
async function goOn(
  db: Db,
  run: PullRun,
  sessionId: string,
  limitedAt: Date,
  now: Date,
): Promise<void> {
  const fixer = getFixer()
  const poll = await fixer.poll(sessionId)
  const there =
    poll.ok && poll.state === "gone" ? await fixer.unarchive(sessionId) : poll
  if (!there.ok && there.code === "UNAVAILABLE") {
    // It must not hold its repository for good.
    const noted = eventAt(run, NO_SESSION)
    const since = noted && noted > limitedAt ? noted : null
    if (since && now.getTime() - since.getTime() > UNHEARD_MS) {
      return startAgain(db, run, now, there.message)
    }
    await movePull(
      db,
      run,
      { error: there.message },
      now,
      since ? undefined : NO_SESSION,
      there.message,
    )
    return
  }
  const alone = poll.ok && wentOnAlone(poll, limitedAt)
  // Stored before the call: after a crash during it, a new session starts.
  const starting = await movePull(
    db,
    run,
    { state: "starting", limitedAt: null, blockedOn: null, error: null },
    now,
  )
  if (!starting) return
  if (!alone) {
    const sent = there.ok
      ? await fixer.send(sessionId, `${LIMIT.words}\n\n${RESUME.goOn}`)
      : there
    if (!sent.ok) {
      const limit = limitInError(sent.message, now)
      if (limit) {
        await noteRefusal(db, limit, now)
        return notTaken(db, starting, run, now)
      }
      return startAgain(db, starting, now, sent.message)
    }
  }
  const last = poll.ok ? new Date(poll.lastMessage?.at ?? NaN) : null
  const running = await movePull(
    db,
    starting,
    {
      state: "running",
      startedAt: now,
      heardAt: alone ? null : last && !Number.isNaN(+last) ? last : now,
    },
    now,
    LIMIT.resumed,
  )
  if (!running) {
    // Stopped, or written to, while the message went in.
    const current = await db.pullRun.findUnique({ where: { id: run.id } })
    if (current && !isOver(current.state)) return
    await fixer.stop(sessionId)
    await fixer.archive(sessionId)
  }
}

/** A session that may still be at work never runs beside the next one. */
async function putAway(run: PullRun) {
  if (run.sessionId) await getFixer().stop(run.sessionId)
  await archive(run)
}

/** The session is lost: a new one starts. */
async function startAgain(db: Db, run: PullRun, now: Date, why: string) {
  const again = await movePull(
    db,
    run,
    {
      state: "starting",
      attempts: Math.max(0, run.attempts - 1),
      sessionId: null,
      sessionUrl: null,
      limitedAt: null,
      heardAt: null,
      blockedOn: null,
    },
    now,
    PULL_RUN.goneSession,
    why,
  )
  if (again) await putAway(run)
}

/** `allowed`: whether a session may start or go on in this pass. */
async function start(
  db: Db,
  run: PullRun,
  now: Date,
  allowed: boolean,
): Promise<void> {
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    include: { org: { select: { pullCare: true, pullRule: true } } },
  })
  // One under way is finished; one not started yet is dropped.
  if (run.attempts === 0) {
    if (!repo.fixingEnabled) {
      await end(db, run, now, "cancelled", PULL_RUN.fixingOff)
      return
    }
    if (!run.merge && !repo.org.pullCare) {
      await end(db, run, now, "cancelled", PULL_RUN.careOff)
      return
    }
  }
  const seen = await look(db, run)
  if (!seen.ok) return forgeTrouble(db, run, now, seen.message)
  const { pr, linked, sha } = seen
  if (pr.merged) {
    await end(db, run, now, "cancelled", PULL_RUN.mergedByOther)
    return
  }
  const moved = pr.ownBranch
    ? changed(pr, sha, run, run.headSha)
    : PULL_RUN.fork
  if (moved) {
    await end(db, run, now, "stopped", moved)
    return
  }
  const claimed = await fixClaim(db, run.repoId, {
    number: run.prNumber,
    head: run.headRef,
  })
  if (claimed) {
    await end(db, run, now, "cancelled", PULL_RUN.claimed(claimed.number))
    return
  }
  const checks = await failingOn(linked, run.headSha)
  if (!checks.ok) return forgeTrouble(db, run, now, checks.message)
  const fine = checks.failing.length === 0 && pr.mergeable !== false
  // After a person's press there is nothing left to judge.
  let judging = run.judging && !run.merge
  if (fine) {
    // The forge has not said yet whether it conflicts: the next pass asks.
    if (pr.mergeable === null) return
    // Green after all: what a press waits for.
    if (run.merge) {
      await movePull(db, run, { state: "checking", checkingAt: now }, now)
      return
    }
    if (!judging) {
      await end(db, run, now, "cancelled", PULL_RUN.fine)
      return
    }
  }

  const listed = await linked.forge.listOpenPullRequests(linked.repo)
  if (!listed.ok) return forgeTrouble(db, run, now, listed.message)
  if (sharedHead(run.headRef, repo, listed)) {
    await end(db, run, now, "stopped", PULL_RUN.shared)
    return
  }

  if (judging) {
    const may = await whyPerson(db, run, linked)
    if (!may.ok) return forgeTrouble(db, run, now, may.message)
    if (may.why && fine) {
      await end(db, run, now, "stopped", may.why, {
        verdict: "person",
        reason: may.why,
      })
      return
    }
    if (may.why) {
      // It is still got green, for a person to merge.
      const plain = await movePull(db, run, { judging: false }, now)
      if (!plain) return
      run = plain
      judging = false
    }
  }

  if (!allowed) return
  const fixer = getFixer()
  const status = await fixer.status()
  if (!status.ok || !status.signedIn) {
    await movePull(
      db,
      run,
      { blockedOn: status.ok ? PULL_RUN.signedOut : status.message },
      now,
    )
    return
  }
  if (run.limitedAt && run.sessionId) {
    return goOn(db, run, run.sessionId, run.limitedAt, now)
  }
  if (run.attempts >= MAX_ATTEMPTS) {
    await end(db, run, now, "failed", run.error ?? PULL_RUN.noSession)
    return
  }
  const extra = await readsForPull(db, run, repo)
  if (!extra.ok) return forgeTrouble(db, run, now, extra.message)
  const names = extra.reads.map((read) => read.repo)
  // Interrupted while that one was sent on.
  await putAway(run)
  const task = buildPullTask({
    repo: repo.fullName,
    number: run.prNumber,
    title: pr.title,
    author: pr.author,
    headRef: run.headRef,
    baseRef: run.baseRef,
    rule: effectiveRule(repo.org.pullRule),
    appRules: await appRules(db, repo.id),
    judge: judging,
    askedFor: run.merge,
    draft: pr.draft,
    conflicts: pr.mergeable === false,
    failing: checks.failing,
    running: checks.runs.some((check) => check.state === "pending"),
    ageDays: Math.max(
      0,
      Math.floor((now.getTime() - pr.createdAt.getTime()) / DAY),
    ),
    protectedPaths: protectedFor(repo),
    instructions: repo.fixerInstructions,
    reads: extra.reads,
    fixedPrivate: extra.fixedPrivate,
  })
  // Stored before the call: a crash during it still counts as a try.
  const starting = await movePull(
    db,
    run,
    {
      state: "starting",
      attempts: run.attempts + 1,
      conflicted: run.conflicted || pr.mergeable === false,
      taskText: task,
      sessionId: null,
      sessionUrl: null,
      blockedOn: null,
      error: null,
    },
    now,
    ...(extra.left.length > 0
      ? [READS.leftOut, READS.leftOutWhy(extra.left)]
      : []),
  )
  if (!starting) return

  const session = await fixer.start({
    repo: repo.fullName,
    baseBranch: run.headRef,
    ...(names.length > 0 ? { readRepos: names } : {}),
    task,
    title: `Pull request #${run.prNumber} of ${repo.fullName}`,
    environmentId: repo.fixerEnvironmentId,
  })
  if (!session.ok) {
    const limit = limitInError(session.message, now)
    if (limit) {
      await noteRefusal(db, limit, now)
      return notTaken(db, starting, run, now)
    }
    if (starting.attempts >= MAX_ATTEMPTS || session.code === "CONFLICT") {
      await end(db, starting, now, "failed", session.message)
      return
    }
    await movePull(
      db,
      starting,
      { error: session.message },
      now,
      "Session did not start",
      session.message,
    )
    return
  }
  // A person may have written to the run while it started.
  let current: PullRun | null = starting
  for (let tried = 0; current?.state === "starting" && tried < 3; tried++) {
    const running: PullRun | null = await movePull(
      db,
      current,
      {
        state: "running",
        sessionId: session.externalId,
        sessionUrl: session.url,
        startedAt: now,
        heardAt: null,
        limitedAt: null,
        worked: true,
      },
      now,
      "Session started",
      "Claude Code cloud session on your account",
    )
    if (running) return
    current = await db.pullRun.findUnique({ where: { id: run.id } })
  }
  // Stopped while it was starting.
  await fixer.stop(session.externalId)
  await fixer.archive(session.externalId)
}

/** Whether a session that was woken has said something since. */
function heard(run: PullRun, { lastMessage }: FixerPoll): boolean {
  if (!run.heardAt) return true
  if (!lastMessage) return false
  const at = Date.parse(lastMessage.at ?? "")
  return Number.isNaN(at)
    ? !saysLimit(lastMessage.text)
    : at > run.heardAt.getTime()
}

async function watch(db: Db, run: PullRun, now: Date): Promise<void> {
  const fixer = getFixer()
  const overdue =
    run.startedAt !== null &&
    now.getTime() - run.startedAt.getTime() > SESSION_TIMEOUT_MS
  if (!run.sessionId) {
    await end(db, run, now, "failed", PULL_RUN.lost)
    return
  }
  const poll = await fixer.poll(run.sessionId)
  if (!poll.ok) {
    if (overdue) await end(db, run, now, "failed", poll.message)
    else await movePull(db, run, { error: poll.message }, now)
    return
  }
  const message = poll.lastMessage?.text
  const left = readLeft(message) ?? readAbandon(message)?.note
  const said = readVerdict(message)
  const recorded = await confirmLimit(recordedLimit(poll, now), now)
  const ended = poll.state === "turn_ended" || poll.state === "gone"
  const fresh = heard(run, poll)
  const limit = await confirmLimit(
    ended && fresh
      ? endedOnLimit(poll, Boolean(left || said || readNote(message)), now)
      : null,
    now,
  )
  if (limit) return hold(db, run, now, limit)
  // Right after it was woken, its record can still be the one from before.
  const tells =
    (ended && fresh) ||
    (poll.state === "working" &&
      run.startedAt !== null &&
      now.getTime() - run.startedAt.getTime() >= PROOF_MS)
  if (recorded && tells) {
    await noteLimit(db, recorded, run.startedAt, now)
  } else if (!recorded && (tells || poll.state === "blocked")) {
    await sessionWorks(db, run.startedAt, now)
  }
  if (poll.state === "blocked") {
    const blockedOn = oneLine(poll.blockedOn ?? "The session waits for you.")
    await movePull(
      db,
      run,
      { state: "blocked", blockedOn, error: null },
      now,
      run.state === "blocked" ? undefined : "Waiting for you",
      blockedOn,
    )
    return
  }
  if (poll.state === "working") {
    if (run.state === "blocked") {
      await movePull(
        db,
        run,
        { state: "running", blockedOn: null, startedAt: now },
        now,
        "Session resumed",
      )
    } else if (recorded) {
      // Its time does not run while the account is out of usage.
      await movePull(db, run, { startedAt: now }, now)
    } else if (overdue) {
      await fixer.stop(run.sessionId)
      await end(db, run, now, "failed", PULL_RUN.tooLong)
    }
    return
  }

  // The turn that ended is the one before it was woken.
  if (!fresh) {
    const lost =
      poll.state === "gone" ||
      now.getTime() - (run.startedAt ?? now).getTime() > UNHEARD_MS
    if (!lost) return
    const again =
      recorded ??
      (poll.lastMessage?.at
        ? null
        : await confirmLimit(endedOnLimit(poll, false, now), now))
    return again
      ? hold(db, run, now, again)
      : startAgain(db, run, now, RESUME.silent)
  }

  // The turn ended. Words that say "leave it" count over anything pushed.
  if (left) {
    await end(db, run, now, "stopped", PULL_RUN.leftAlone, {
      note: left,
      detail: left,
    })
    return
  }
  const note = said ? said.note : readNote(message)
  // A person's press or cancel meanwhile counts over the verdict.
  const acts = run.judging && !run.merge
  const judged = said ? { verdict: said.verdict, reason: said.reason } : {}
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  const branch = usableBranch(poll.branch, run, repo)
  const seen = await look(db, run)
  if (!seen.ok) return forgeTrouble(db, run, now, seen.message)
  const { pr, linked, sha } = seen
  if (pr.merged) {
    await end(db, run, now, "cancelled", PULL_RUN.mergedByOther, { note })
    return
  }
  if (said?.verdict === "close") {
    const moved = changed(pr, sha, run, run.headSha)
    if (moved) await end(db, run, now, "stopped", moved, { note })
    else if (acts) await closePull(db, run, linked, said, now)
    else {
      await end(db, run, now, "stopped", PULL_RUN.leftAlone, {
        note: note ?? said.reason,
        ...judged,
      })
    }
    return
  }
  const found = branch
    ? await linked.forge.getBranch(linked.repo, branch)
    : null
  if (found && !found.ok) return forgeTrouble(db, run, now, found.message)
  const pushed = found?.branch?.sha
  // Already added: Kaido stopped before it could say so.
  const added = Boolean(pushed) && sha === pushed && pushed !== run.headSha
  const moved = changed(pr, sha, run, added ? pushed! : run.headSha)
  if (moved) {
    await end(db, run, now, "stopped", moved, { note })
    return
  }
  const merge =
    run.merge ||
    (acts && (said?.verdict === "merge" || said?.verdict === "fix"))
  if (!branch || !pushed || pushed === run.headSha) {
    if (merge && said?.verdict === "merge") {
      const checking = await movePull(
        db,
        run,
        {
          state: "checking",
          checkingAt: now,
          merge,
          note,
          ...judged,
          blockedOn: null,
          error: null,
        },
        now,
        JUDGE.verdict.merge,
        said.reason,
      )
      if (checking) {
        await archive(checking)
        await wakeRepo(db, checking.repoId, "pull request session over")
      }
      return
    }
    const why =
      said?.verdict === "person" ? PULL_RUN.leftAlone : PULL_RUN.nothing
    await end(db, run, now, "stopped", why, { note, ...judged })
    return
  }
  // What the session changed, not what a merge of the base brought in. Looked
  // at also when the commits are on the branch already: a session can push.
  const [since, after, before] = await Promise.all([
    linked.forge.compare(linked.repo, run.headSha, pushed),
    linked.forge.compare(linked.repo, run.baseRef, pushed),
    linked.forge.compare(linked.repo, run.baseRef, run.headSha),
  ])
  for (const diff of [since, after, before]) {
    if (diff.ok) continue
    if (diff.code !== "TOO_LARGE") {
      return forgeTrouble(db, run, now, diff.message)
    }
    const why = added ? PULL_RUN.tooLargeAdded : PULL_RUN.tooLarge
    await end(db, run, now, "stopped", why, { note })
    return
  }
  if (!since.ok || !after.ok || !before.ok) return
  const own = new Set([...after.files, ...before.files])
  const isProtected = picomatch(protectedFor(repo), { dot: true })
  const hit = since.files.filter((file) => own.has(file) && isProtected(file))
  if (hit.length > 0) {
    const files = oneLine(hit.join(", "))
    const why = added
      ? PULL_RUN.protectedAdded(files)
      : PULL_RUN.protected(files)
    await end(db, run, now, "stopped", why, { note })
    return
  }
  let held = run
  if (!added) {
    // The last look before the push: a stop or another write wins over it.
    const claimed = await movePull(db, run, {}, now)
    if (!claimed) return
    held = claimed
    const moved = await linked.forge.advanceBranch(
      linked.repo,
      run.headRef,
      pushed,
    )
    if (!moved.ok) {
      if (moved.code === "UNAVAILABLE" || moved.code === "RATE_LIMITED") {
        return forgeTrouble(db, held, now, moved.message)
      }
      await end(db, held, now, "stopped", PULL_RUN.refusedPush, { note })
      return
    }
  }
  const checking = await movePull(
    db,
    held,
    {
      state: "checking",
      headSha: pushed,
      checkingAt: now,
      merge,
      note,
      ...judged,
      blockedOn: null,
      error: null,
    },
    now,
    "Commits added",
    pushed.slice(0, 7),
  )
  if (checking) {
    await archive(checking)
    await wakeRepo(db, checking.repoId, "pull request session over")
  }
}

/**
 * The names of the checks that must show on a commit the fixer made: those of
 * the commit it started from, back through earlier runs that made that one. A
 * check that never registers is not a check that passed.
 */
export async function checksBefore(
  db: Db,
  linked: Linked,
  run: Pick<PullRun, "repoId" | "prNumber" | "startSha" | "headSha">,
): Promise<Result<{ names: string[] }>> {
  const names = new Set<string>()
  const seen = new Set([run.headSha])
  let sha: string | undefined = run.startSha
  for (let step = 0; sha && step < 8; step++) {
    if (!seen.has(sha)) {
      seen.add(sha)
      const checks = await linked.forge.getChecks(linked.repo, sha)
      if (!checks.ok) return checks
      for (const check of checks.runs) names.add(check.name)
    }
    const earlier: { startSha: string }[] = await db.pullRun.findMany({
      where: { repoId: run.repoId, prNumber: run.prNumber, headSha: sha },
      select: { startSha: true },
    })
    sha = earlier.find((row) => !seen.has(row.startSha))?.startSha
  }
  return ok({ names: [...names] })
}

/** What the checks on a commit come to, for a pull request. */
function judge(
  runs: ForgeCheckRun[],
  required: string[],
  waited: number,
): "passed" | "failed" | "pending" | "none" {
  // Every check counts here, not only the required ones: all of it goes green.
  if (runs.some((check) => check.state === "failed")) return "failed"
  if (required.some((name) => !runs.some((check) => check.name === name))) {
    return "pending"
  }
  if (runs.length === 0) return waited >= CI_SETTLE_MS ? "none" : "pending"
  return judgeChecks(runs, [], waited).state
}

/**
 * Merges what a person asked to be merged, or what was judged so by the team's
 * rule, at the one commit that was checked.
 * The caller has looked: it is open, no draft, and green.
 */
export async function finishMerge(
  db: Db,
  run: PullRun,
  { pr, linked }: { pr: ForgePullRequestState; linked: Linked },
  now: Date,
): Promise<void> {
  const waited = now.getTime() - (run.checkingAt ?? run.createdAt).getTime()
  const claimed = await fixClaim(db, run.repoId, {
    number: run.prNumber,
    head: run.headRef,
  })
  if (claimed) {
    await end(db, run, now, "stopped", PULL_RUN.claimed(claimed.number))
    return
  }
  // Branch protection is never gone around, also where the App could.
  if (pr.blocked) {
    // Right after a push the forge may not have caught up.
    if (run.headSha !== run.startSha && waited < 2 * CI_SETTLE_MS) return
    await end(db, run, now, "stopped", PULL_RUN.blocked)
    return
  }
  // From here a cancel comes too late, and only one pass gets this far.
  const merging = await movePull(db, run, { state: "merging" }, now)
  if (!merging) return
  const result = await linked.forge.mergePullRequest(
    linked.repo,
    run.prNumber,
    run.headSha,
    { squashFirst: true },
  )
  if (!result.ok) {
    const transient =
      result.code === "UNAVAILABLE" || result.code === "RATE_LIMITED"
    if (transient && waited <= CI_TIMEOUT_MS) {
      await movePull(
        db,
        merging,
        { state: "checking", error: result.message },
        now,
      )
      return
    }
    await end(
      db,
      merging,
      now,
      "stopped",
      PULL_RUN.refusedMerge(result.message),
    )
    return
  }
  await end(db, merging, now, "merged", PULL_RUN.mergedInto(run.baseRef), {
    detail:
      run.mergeBy === null ? JUDGE.byRule : PULL_RUN.atRequest(run.mergeBy),
  })
  await settleMerged(db, run, now)
}

/** As for any merge: fix runs that own it, and the list. */
async function settleMerged(db: Db, run: PullRun, now: Date) {
  await pullRequestMerged(db, { repoId: run.repoId, prNumber: run.prNumber })
  await markPullsStale(db, run.repoId, now)
}

/** After a push, or while a press waits: did it get green? */
async function check(db: Db, run: PullRun, now: Date): Promise<void> {
  const since = run.checkingAt ?? run.createdAt
  const waited = now.getTime() - since.getTime()
  const seen = await look(db, run)
  if (!seen.ok) return forgeTrouble(db, run, now, seen.message)
  const { pr, linked, sha } = seen
  if (pr.merged) {
    await end(db, run, now, "merged", PULL_RUN.mergedByOther)
    await settleMerged(db, run, now)
    return
  }
  const moved = changed(pr, sha, run, run.headSha)
  if (moved) {
    await end(db, run, now, "stopped", moved)
    return
  }
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  const checks = await failingOn(linked, run.headSha)
  if (!checks.ok) return forgeTrouble(db, run, now, checks.message)
  const before = await checksBefore(db, linked, run)
  if (!before.ok) return forgeTrouble(db, run, now, before.message)
  // What a person accepted holds for the head they saw, not the fixer's.
  const own = run.headSha === run.startSha
  const accepted = own ? run.acceptedChecks : []
  const expected = [
    ...new Set([...repo.requiredChecks, ...before.names]),
  ].filter((name) => !accepted.includes(name))
  let verdict = judge(checks.runs, expected, waited)
  // The forge needs a moment after a push to work out the conflicts.
  if (pr.mergeable === false && waited >= CI_SETTLE_MS) verdict = "failed"
  else if (pr.mergeable !== true && verdict !== "failed") verdict = "pending"

  if (verdict === "failed") {
    // A press that waited on running checks goes to the fixer.
    if (
      run.merge &&
      run.mayFix &&
      !run.worked &&
      repo.fixingEnabled &&
      pr.ownBranch
    ) {
      const queued = await movePull(
        db,
        run,
        { state: "queued", checkingAt: null, error: null },
        now,
        PULL_RUN.toFixer,
      )
      if (queued) await wakeRepo(db, run.repoId, "pull request to fix")
      return
    }
    const links = checks.failing
      .map((row) => `${oneLine(row.name, 100)} ${row.url ?? ""}`.trim())
      .join(", ")
    const why = checks.failing.length
      ? PULL_RUN.stillRed
      : PULL_RUN.stillConflicts
    await end(db, run, now, "stopped", why, { detail: links || why })
    return
  }
  if (verdict === "pending") {
    if (waited > CI_TIMEOUT_MS) {
      const missing = expected.filter(
        (name) => !checks.runs.some((row) => row.name === name),
      )
      const why = missing.length
        ? PULL_RUN.missing(oneLine(missing.join(", ")))
        : PULL_RUN.noResult
      // The repository's required checks are not a press's to waive.
      await end(db, run, now, "stopped", why, {
        missingChecks: missing.filter(
          (name) => !repo.requiredChecks.includes(name),
        ),
      })
      return
    }
    if (run.error) await movePull(db, run, { error: null }, now)
    return
  }
  if (!run.merge) {
    await end(
      db,
      run,
      now,
      "passed",
      verdict === "none" ? PULL_RUN.noChecks : PULL_RUN.green,
    )
    return
  }
  // No checks is not green: only a person decides that.
  if (verdict === "none" && !(run.acceptNoChecks && own)) {
    await end(db, run, now, "stopped", PULL_RUN.noChecksMerge)
    return
  }
  // With conflicts no checks run, so the commit it started from does not say
  // which should. A person looks and presses again.
  if (!own && run.conflicted && repo.requiredChecks.length === 0) {
    await end(db, run, now, "stopped", PULL_RUN.unknownChecks)
    return
  }
  if (run.mergeBy === null) {
    const may = await whyPerson(db, run, linked)
    if (!may.ok) return forgeTrouble(db, run, now, may.message)
    if (may.why) {
      await end(db, run, now, "stopped", may.why)
      return
    }
  }
  await finishMerge(db, run, { pr, linked }, now)
}

/** Moves one run one step. */
export async function advancePull(
  db: Db,
  run: PullRun,
  now: Date,
  { session = true }: { session?: boolean } = {},
): Promise<void> {
  if (isOver(run.state)) return
  switch (run.state) {
    case "queued":
    case "starting":
      return start(db, run, now, session)
    case "running":
    case "blocked":
      return watch(db, run, now)
    case "checking":
      return check(db, run, now)
    case "merging":
      // Left there by a pass that did not finish.
      if (now.getTime() - run.updatedAt.getTime() < 2 * MINUTE) return
      return check(db, run, now)
    default:
      return
  }
}

/** A person stops a run. */
export async function stopPullRun(
  db: Db,
  runId: string,
  orgId: string,
  by: string,
  now: Date,
): Promise<{ ok: true } | { ok: false; reason: "none" | "over" | "busy" }> {
  // Twice: a pass may write between the read and the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await db.pullRun.findFirst({ where: { id: runId, orgId } })
    if (!run) return { ok: false, reason: "none" }
    if (isOver(run.state)) return { ok: false, reason: "over" }
    if (run.state === "merging") return { ok: false, reason: "busy" }
    const stopped = await movePull(
      db,
      run,
      {
        state: "cancelled",
        outcome: PULL_RUN.stoppedBy(by),
        blockedOn: null,
        // It is not judged again until it changes.
        ...(run.judging
          ? { verdict: "person", reason: PULL_RUN.stoppedBy(by) }
          : {}),
      },
      now,
      "Stopped",
      `by ${by}`,
    )
    if (!stopped) continue
    if (stopped.sessionId) {
      await getFixer().stop(stopped.sessionId)
      await archive(stopped)
    }
    await wakeRepo(db, stopped.repoId, "pull request run stopped")
    return { ok: true }
  }
  return { ok: false, reason: "busy" }
}
