import { TRIED } from "@/lib/core/pulls/tried"
import { timelineOf } from "@/lib/core/fix/store"
import { githubHost } from "@/lib/core/forge/github/app"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import {
  pullWaitsForMachine,
  waitsForMachine,
  waitsForPermission,
} from "@/lib/core/fix/free-machine"
import { NEEDS_HUMAN_LABEL } from "@/lib/core/fix/machine"
import { fullRepos } from "@/lib/core/fix/places"
import { shortRepo } from "@/lib/core/issues/labels"
import { CI, repairsChecks, UNFINISHED_STATES } from "@/lib/core/fix/states"
import {
  askedPermission,
  ASKS_PERMISSION,
  type PermissionAsk,
} from "@/lib/core/fix/permission"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import { batchViews } from "@/lib/core/batches/view"
import { issueTitle } from "@/lib/core/issues/labels"
import { llmConfig } from "@/lib/core/review/llm"
import { stateView } from "@/lib/core/state/issue"
import { pullState, type PullFacts } from "@/lib/core/state/pull"
import { batchFacts, fixerFacts, runStates } from "@/lib/core/state/read"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import type { ForgeProvider } from "@/lib/generated/prisma/enums"
import {
  BLOCK,
  CLOSE,
  IN_MAIN,
  JUDGE,
  OPINION,
  PULL_RUN,
  PULLS,
  WAITS,
} from "@/lib/strings/pulls"
import { afterPull } from "@/lib/strings/state"

import { pullAsk } from "./ask"
import { blockOf, githubPullUrl, stuckOf } from "./block"
import {
  conflictCapReached,
  failingUpdate,
  judgeCapReached,
  leftConflicts,
  leftTo,
  onlyConflicts,
  judgeable,
  passedUpdate,
  releaseToStart,
  ruleCapReached,
  sharedHead,
  triesOf,
  wasAt,
} from "./care"
import { holds, mergesItself } from "./claims"
import { draftWhy, type KnownRepo } from "./draft"
import { droppedByRenovate } from "./dropped"
import { holdReason, stepOf } from "./hold"
import { judgedAs, judgedAt, leftFor } from "./judge"
import { changeOf, toKnow, whyFailed, wrongWith } from "./know"
import {
  lastSaid,
  modelPaused,
  ownChange,
  ownWords,
  plainWords,
  recommend,
} from "./opinion"
import { closeWhy, notStarted, standing, type Standing } from "./ready"
import { storedPulls, type StoredPull } from "./snapshot"
import {
  isOver,
  isStuck,
  restsOn,
  restsUntil,
  waitsForIssue,
  waitsForTurn,
  waitsOutside,
} from "./store"
import { comesFirst, waitingTurns } from "./turns"
import { carriedBy, checksAreIn } from "./update"
import { ruleKeyNow, waitsByRule } from "./wait"
import { whyPull } from "./why-you"

/** The organization's open pull requests, from the snapshots alone. */

/** In the order they are shown. */
export const OPENERS = ["kaido", "people", "bots"] as const
export type Opener = (typeof OPENERS)[number]

export type OpenPullsFilter = {
  repoId?: string
  openedBy?: Opener
  /** Only those that wait for a person, as `needYou` counts them. */
  needsYou?: boolean
  /** `needsYou` leaves out what the card of an open issue asks (`onIssue`). */
  apart?: boolean
  /** Without those merged just now. */
  hideMerged?: boolean
  /** Only this one. */
  number?: number
  offset?: number
  limit?: number
}

type Found = StoredPull & {
  repoId: string
  repo: string
  url: string | null
}

const runBrief = {
  ...TRIED,
  id: true,
  repoId: true,
  prNumber: true,
  merge: true,
  outcome: true,
  note: true,
  conflicted: true,
  verdict: true,
  reason: true,
  ruleKey: true,
  baseRef: true,
  blockedOn: true,
  stuck: true,
  sessionUrl: true,
  updatedAt: true,
  missingChecks: true,
  acceptNoChecks: true,
  acceptedHold: true,
  checkingAt: true,
  awaits: true,
  outsideAt: true,
  outsideNote: true,
  worked: true,
  limitedAt: true,
  waitingForIssue: {
    select: { number: true, app: { select: { name: true } } },
  },
  protectedFiles: true,
  protectedWhy: true,
  ask: true,
} as const

type Brief = Prisma.PullRunGetPayload<{ select: typeof runBrief }>

/** What the list says about the fixer's run. */
function brief(
  run: Brief | undefined,
  head: string,
  closed: boolean,
  permission: PermissionAsk | null,
  now: Date,
) {
  // Opened again: what is left of it is what the fixer said.
  const reopened = run?.state === "closed" && !closed
  const asks =
    run !== undefined &&
    isStuck(run) &&
    !waitsForIssue(run) &&
    !waitsForTurn(run)
  return run
    ? {
        runId: run.id,
        state: asks
          ? ("blocked" as const)
          : reopened
            ? ("stopped" as const)
            : run.state,
        merge: run.merge,
        stuck: run.merge && asks,
        asks:
          run.merge && run.headSha === head && run.protectedFiles.length > 0,
        missing:
          run.headSha !== head
            ? []
            : restsUntil(run, now)
              ? restsOn(run)
              : run.missingChecks,
        outcome: reopened ? run.closeWhy : (run.outcome ?? run.blockedOn),
        note: run.note,
        permission,
        sessionUrl: run.sessionUrl,
        at: run.updatedAt.toISOString(),
      }
    : null
}

/** It was judged so by the team's rule, and something kept Kaido from it. */
const judgedUseless = (run: Brief | undefined, pull: StoredPull) =>
  run?.verdict === "close" &&
  run.state === "stopped" &&
  run.headSha === pull.headSha
    ? run.reason
    : null

function linkFor(
  connection: { provider: ForgeProvider; baseUrl: string | null },
  githubWeb: string,
  repo: string,
  number: number,
): string | null {
  // Built here rather than taken from the forge's answer, so it can only
  // point at the connection's own host.
  if (connection.provider === "github") {
    return githubPullUrl(githubWeb, repo, number)
  }
  const name = parseRepoName(repo)
  return name && connection.baseUrl
    ? `${connection.baseUrl.replace(/\/+$/, "")}/${name}/pulls/${number}`
    : null
}

export async function listOpenPulls(
  db: Db,
  orgId: string,
  {
    repoId,
    openedBy,
    needsYou: onlyNeedsYou = false,
    apart = false,
    hideMerged = false,
    number,
    offset = 0,
    limit = 50,
  }: OpenPullsFilter = {},
  now = new Date(),
) {
  const [org, repos, app] = await Promise.all([
    db.organization.findUnique({
      where: { id: orgId },
      select: {
        pullCare: true,
        pullJudge: true,
        pullRule: true,
        pullRunsPerDay: true,
      },
    }),
    db.repo.findMany({
      where: { orgId },
      orderBy: { fullName: "asc" },
      select: {
        id: true,
        fullName: true,
        baseBranch: true,
        targetBranch: true,
        fixingEnabled: true,
        requiredChecks: true,
        mergeWorkflows: true,
        judgeWorkflows: true,
        strategy: true,
        rulesChooseDelivery: true,
        batching: true,
        slowChecks: true,
        connection: {
          select: {
            provider: true,
            baseUrl: true,
            mayWorkflows: true,
            appPage: true,
            installationPage: true,
          },
        },
        pullRequestSnapshot: true,
      },
    }),
    db.githubApp.findUnique({ where: { id: "install" } }),
  ])
  const chosen = repoId ? repos.filter((repo) => repo.id === repoId) : repos
  const githubWeb = githubHost(app?.htmlUrl).web

  const judges = Boolean(org?.pullCare && org.pullJudge)
  const takenUp = (pull: StoredPull) =>
    onlyConflicts(pull) ||
    failingUpdate(pull) ||
    releaseToStart(pull) ||
    (judges && judgeable(pull))
  // Whether the fixer takes it up now depends on the others there.
  const byItself = !chosen.some((repo) =>
    storedPulls(repo.pullRequestSnapshot?.items).some(
      (pull) => pull.number === number && takenUp(pull),
    ),
  )
  const found: (Found & {
    provider: ForgeProvider
    fixing: boolean
    requiredChecks: string[]
    from: (typeof repos)[number]
  })[] = chosen.flatMap((repo) =>
    storedPulls(repo.pullRequestSnapshot?.items)
      .filter(
        (pull) => number === undefined || !byItself || pull.number === number,
      )
      .map((pull) => ({
        ...pull,
        repoId: repo.id,
        repo: repo.fullName,
        provider: repo.connection.provider,
        fixing: repo.fixingEnabled,
        // The slow ones are its batch's to run.
        requiredChecks: repo.batching
          ? repo.requiredChecks.filter(
              (name) => !repo.slowChecks.includes(name),
            )
          : repo.requiredChecks,
        from: repo,
        url: linkFor(repo.connection, githubWeb, repo.fullName, pull.number),
      })),
  )

  // A draft can wait for one of another repository.
  const known: KnownRepo[] = found.some((pull) => pull.draft)
    ? repos.map(({ id, fullName, pullRequestSnapshot: row }) => ({
        id,
        fullName,
        open: storedPulls(row?.items).filter((pull) => !pull.closed),
        whole: Boolean(row?.readAt && !row.truncated && !row.error),
      }))
    : []

  const runs = await db.fixRun.findMany({
    where: {
      orgId,
      repoId: { in: chosen.map((repo) => repo.id) },
      OR: [
        { prNumber: { in: found.map((pull) => pull.number) } },
        { branch: { in: found.map((pull) => pull.head) } },
      ],
    },
    orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    select: {
      id: true,
      number: true,
      state: true,
      ciState: true,
      repoId: true,
      prNumber: true,
      branch: true,
      strategy: true,
      deliveryByRules: true,
      targetBranch: true,
      protectedFiles: true,
      protectedWhy: true,
      headSha: true,
      sessionId: true,
      mergeNote: true,
      outcome: true,
      sessionUrl: true,
      issue: {
        select: {
          id: true,
          number: true,
          title: true,
          severity: true,
          kind: true,
          status: true,
          heldAt: true,
          heldByName: true,
          fixerSince: true,
          publicSummary: true,
          app: { select: { name: true, archivedAt: true } },
          reports: {
            orderBy: { createdAt: "asc" },
            take: 1,
            select: { text: true },
          },
        },
      },
    },
  })
  const allPullRuns = (
    await db.pullRun.findMany({
      where: {
        orgId,
        repoId: { in: chosen.map((repo) => repo.id) },
        prNumber: { in: found.map((pull) => pull.number) },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: runBrief,
    })
  ).map((run) => [`${run.repoId}#${run.prNumber}`, run] as const)
  // The newest run of the fixer on each, and the last step one asked for.
  const pullRuns = new Map(allPullRuns)
  /** The rule as it is now, where one waits by it. */
  const ruleKeys = new Map<string, string>()
  for (const { repoId, waitsUntil } of pullRuns.values()) {
    if (waitsUntil && !ruleKeys.has(repoId)) {
      ruleKeys.set(repoId, await ruleKeyNow(db, repoId, org?.pullRule ?? ""))
    }
  }
  /** All of them on each, newest first. */
  const runsOn = Map.groupBy(allPullRuns.toReversed(), ([key]) => key)
  const steps = new Map(
    allPullRuns.flatMap(([key, run]) =>
      run.holdWhy ? [[key, run.holdWhy] as const] : [],
    ),
  )
  // Only these few are read with their timeline.
  const permissions = new Map(
    (
      await db.pullRun.findMany({
        where: {
          id: { in: allPullRuns.map(([, run]) => run.id) },
          ...ASKS_PERMISSION,
        },
      })
    ).map((run) => [run.id, askedPermission(run)] as const),
  )
  // So are those the fixer would close: why Kaido did not is only in there.
  const leftOpen = new Map(
    (
      await db.pullRun.findMany({
        where: {
          id: { in: [...pullRuns.values()].map(({ id }) => id) },
          closeWhy: { not: null },
          state: { not: "closed" },
        },
        select: { id: true, timeline: true },
      })
    ).map(
      (run) =>
        [
          run.id,
          timelineOf(run).findLast(({ event }) => event === CLOSE.left)
            ?.detail ?? null,
        ] as const,
    ),
  )
  const opinions = Map.groupBy(
    await db.pullOpinion.findMany({
      where: {
        repoId: { in: chosen.map((repo) => repo.id) },
        prNumber: { in: found.map((pull) => pull.number) },
      },
    }),
    (row) => `${row.repoId}#${row.prNumber}`,
  )
  const model = !llmConfig().enabled
    ? "off"
    : (await modelPaused(db, now))
      ? "paused"
      : "on"
  const byPull = new Map(
    runs.flatMap((run) =>
      run.prNumber ? [[`${run.repoId}#${run.prNumber}`, run] as const] : [],
    ),
  )
  const byBranch = new Map(
    runs.flatMap((run) =>
      run.branch ? [[`${run.repoId}:${run.branch}`, run] as const] : [],
    ),
  )
  const batches = await batchViews(
    db,
    chosen.map((repo) => repo.id),
  )
  const appLogin = app?.slug.toLowerCase()

  const fixer = await fixerFacts(db, now)
  const fixStates = await runStates(
    db,
    runs
      .filter(({ state }) => UNFINISHED_STATES.includes(state))
      .map(({ id }) => id),
    fixer,
  )
  const full = await fullRepos(db, [
    ...new Set(
      [...pullRuns.values()].flatMap(({ state, repoId }) =>
        state === "queued" ? [repoId] : [],
      ),
    ),
  ])
  const holdsBy = new Map(
    (
      await db.pullHold.findMany({
        where: { repoId: { in: chosen.map((repo) => repo.id) } },
      })
    ).map((row) => [`${row.repoId}#${row.prNumber}`, row] as const),
  )

  // Then the fixer takes up nothing more by itself, or no more of a kind.
  const dayOver =
    org?.pullCare === true &&
    found.some(takenUp) &&
    (await ruleCapReached(db, orgId, now, org.pullRunsPerDay))
  const spent =
    dayOver ||
    (org?.pullCare === true &&
      found.some(onlyConflicts) &&
      (await conflictCapReached(db, orgId, now, org.pullRunsPerDay)))
  const judgedOut =
    dayOver ||
    (org?.pullCare === true &&
      found.some(
        (pull) => releaseToStart(pull) || (judges && judgeable(pull)),
      ) &&
      (await judgeCapReached(db, orgId, now, org.pullRunsPerDay)))
  /** Whose conflicts the fixer would solve now, and what their state is from. */
  const conflicting = new Map<Found, PullFacts>()
  /** Failing updates that it takes up now, and those another one makes. */
  const failingUpdates: Found[] = []
  const carried: Found[] = []
  /** Green updates that it judges now. */
  const passedUpdates: Found[] = []
  /** Releases whose checks it starts now. */
  const toStart: Found[] = []
  const listed = found.map((pull) => {
    const byApp =
      pull.provider === "github" &&
      pull.isBot &&
      pull.author.toLowerCase().replace(/\[bot\]$/, "") === appLogin
    // A branch name proves nothing, so it only links what the App opened.
    const run =
      byPull.get(`${pull.repoId}#${pull.number}`) ??
      (byApp && pull.ownBranch
        ? byBranch.get(`${pull.repoId}:${pull.head}`)
        : undefined)
    const opener: Opener =
      run || byApp ? "kaido" : pull.isBot ? "bots" : "people"
    const pullRun = pullRuns.get(`${pull.repoId}#${pull.number}`)
    // It stays a while (./read), so that who pressed Merge sees it happen.
    const merged =
      pullRun?.state === "merged" ||
      (run?.state === "merged" && run.prNumber === pull.number)
    const holder = run && holds(run) ? run : null
    const merges = holder !== null && mergesItself(holder, pull)
    const active = pullRun && !isOver(pullRun.state) ? pullRun : null
    const turn =
      active === null &&
      run?.state === "pr_for_human" &&
      run.ciState === CI.turn &&
      run.headSha === pull.headSha
    // The next look sends its failed checks back (`fix/tick.ts`).
    const repairs =
      active === null &&
      run !== undefined &&
      repairsChecks(run) &&
      run.prNumber === pull.number &&
      run.headSha === pull.headSha &&
      pull.checks === "failed" &&
      pull.fixing
    // The label stays on, also once it goes on without one.
    const goesOn =
      turn ||
      repairs ||
      merges ||
      Boolean(active?.merge && (!isStuck(active) || waitsForTurn(active)))
    const needsPerson =
      opener === "kaido" &&
      !goesOn &&
      (run?.state === "pr_for_human" || pull.labels.includes(NEEDS_HUMAN_LABEL))
    const { closed } = pull
    /** By the rule, whatever else is in the way. */
    const waits = waitsByRule(pullRun, pull, ruleKeys.get(pull.repoId), now)
    // A verdict is about the head it was made for. One to wait ends with that.
    const verdict =
      pullRun &&
      (pullRun.waitsUntil && isOver(pullRun.state)
        ? waits
        : !isOver(pullRun.state) || pullRun.headSha === pull.headSha)
        ? judgedAs(pullRun)
        : null
    // What no session judges, as it is a person's by the facts.
    const why =
      judges &&
      pull.fixing &&
      pull.provider === "github" &&
      !pull.draft &&
      !closed &&
      !(pullRun && !isOver(pullRun.state)) &&
      !holder
        ? (leftFor(pull) ?? (run ? JUDGE.ownFix(run.number) : null))
        : null
    const judged =
      verdict && pullRun?.state === "closed" && !closed
        ? { verdict: "person" as const, reason: JUDGE.reopened }
        : (verdict ??
          (why ? { verdict: "person" as const, reason: why } : null))
    // The newest that says so about what is there now.
    const touched = [
      pullRun?.headSha === pull.headSha ? pullRun : undefined,
      run?.state === "pr_for_human" ? run : undefined,
    ].find((row) => row && row.protectedFiles.length > 0)
    const close = merged || closed || holder ? null : closeWhy(pull, pullRun)
    const rows = opinions.get(`${pull.repoId}#${pull.number}`) ?? []
    const holding = [
      pull.databases ?? [],
      steps.get(`${pull.repoId}#${pull.number}`),
    ] as const
    const heldBy = (said: (typeof rows)[number] | null) =>
      merged || closed || pull.draft ? null : holdReason(...holding, said)
    const said = lastSaid(
      rows.filter((row) => row.verdict),
      pull.headSha,
    )
    const reason = heldBy(said)
    // A fix run at work has not finished it yet.
    const opinion =
      merged || closed || pull.draft || holder || pull.provider !== "github"
        ? null
        : recommend(pull, {
            step: heldBy(null),
            close:
              close && !close.older ? close.why : judgedUseless(pullRun, pull),
            own: run ? ownWords(run, pull.headSha) : null,
            failedInBatch:
              run?.state === "pr_for_human" &&
              run.ciState === CI.failedInBatch &&
              run.headSha === pull.headSha
                ? plainWords(run.outcome ?? "", 600)
                : null,
            rows,
            model,
          })
    const toFix =
      opinion?.verdict === "fix"
        ? rows.find(
            (row) =>
              row.verdict === "fix" &&
              !row.pending &&
              row.headSha === pull.headSha &&
              row.baseRef === pull.base,
          )
        : undefined
    // A person was shown it and merges anyway.
    const accepted =
      pullRun?.merge &&
      !isOver(pullRun.state) &&
      pullRun.acceptedHold === reason
    const hold = accepted ? null : reason
    const github = pull.provider === "github"
    const red = pull.checks === "failed" || pull.conflicts === true
    const block =
      !github || merged || closed || pull.draft || holder
        ? null
        : blockOf({
            run: pullRun,
            // The code comes first.
            files: red ? [] : (pull.ciFiles ?? []),
            repo: pull.from,
            connection: pull.from.connection,
            pullUrl: pull.url,
          })
    const unsolved = leftConflicts(pullRun, pull.headSha)
    const care = Boolean(org?.pullCare) && pull.fixing && github
    const ownRuns = (runsOn.get(`${pull.repoId}#${pull.number}`) ?? []).map(
      ([, run]) => run,
    )
    const besides = found.filter(
      (other) => other.repoId === pull.repoId && !other.closed,
    )
    const shared = () =>
      sharedHead(pull.head, pull.from, {
        defaultBranch: pull.from.pullRequestSnapshot?.mainBranch ?? null,
        pullRequests: besides,
      })
    const takesUp =
      care &&
      (onlyConflicts(pull)
        ? !unsolved
        : failingUpdate(pull) && !wasAt(ownRuns, pull.headSha)) &&
      !shared() &&
      triesOf(ownRuns, pull, false).allowed
    const carrier = takesUp ? carriedBy(pull, besides) : null
    // All that ./care asks before it starts, else this would wait for nothing.
    const mayJudge =
      judges &&
      care &&
      // Not only an update, where its time has come.
      (passedUpdate(pull) ||
        (judgeable(pull) &&
          Boolean(pullRun?.waitsUntil) &&
          (waits !== null || pullRun?.headSha === pull.headSha))) &&
      !run &&
      !byBranch.has(`${pull.repoId}:${pull.head}`) &&
      !wasAt(
        ownRuns.filter((one) => !one.waitsUntil),
        pull.headSha,
      ) &&
      !judgedAt(ownRuns, pull.headSha, false) &&
      !shared() &&
      triesOf(ownRuns, pull, false, true).allowed
    const resting = mayJudge && !touched ? waits : null
    const toBeJudged = mayJudge && waits === null
    const startsChecks =
      care &&
      releaseToStart(pull) &&
      !wasAt(ownRuns, pull.headSha) &&
      !shared() &&
      triesOf(ownRuns, pull, false, true).allowed
    const draft =
      pull.draft && !merged && !closed
        ? draftWhy(pull, { repo: pull.repo, repos: known })
        : null
    const batch =
      merged || closed
        ? null
        : (batches.get(`${pull.repoId}#${pull.number}`) ?? null)
    const {
      waitsFor,
      needsYou,
      solves: alone,
      updates,
      judges: judging,
      rests: byTime,
      starts,
    }: Standing = merged || closed
      ? { waitsFor: null, needsYou: false }
      : batch
        ? { waitsFor: batch.says, needsYou: false }
        : standing(pull, {
            fixRun: holder && {
              number: holder.number,
              state: holder.state,
              merges,
              queued: waitsForMachine(holder),
              permission: waitsForPermission(holder),
            },
            needsPerson,
            turn,
            repairs,
            hold,
            advice:
              opinion?.state === "looking"
                ? "looking"
                : opinion?.verdict === "fix"
                  ? "fix"
                  : null,
            block:
              block?.code === "permission"
                ? BLOCK.permission.waitsFor
                : block?.code === "switched_off"
                  ? BLOCK.switchedOff.waitsFor
                  : (block?.title ?? null),
            requiredChecks: pull.requiredChecks,
            draft: draft?.says,
            care,
            solves: takesUp,
            updates: takesUp,
            judges: toBeJudged,
            rests: resting !== null,
            starts: startsChecks,
            carried: carrier,
            unsolved:
              pullRun && unsolved
                ? oneLine(
                    (pullRun.outcome === PULL_RUN.leftAlone
                      ? pullRun.note
                      : pullRun.outcome) ?? "",
                  )
                : null,
            run: pullRun,
            now,
          })
    const left = alone ? leftTo(pull, opener === "people", ownRuns, now) : null
    // What a session asked is about the commit it saw.
    const ended =
      pullRun && pullRun.headSha === pull.headSha
        ? isOver(pullRun.state) || isStuck(pullRun)
        : false
    const permission = (pullRun && permissions.get(pullRun.id)) ?? null
    const onGithub =
      github && !pull.from.mergeWorkflows && (pull.ciFiles ?? []).length > 0
    const stuck = Boolean(pullRun?.merge && isStuck(pullRun))
    const { change, unchecked } = changeOf({
      own: run ? ownChange(run, pull.headSha) : null,
      said,
      issue: run?.issue.publicSummary ?? null,
    })
    const step = hold ? stepOf(...holding, said) : null
    const hadFixer = opener === "kaido" || ownRuns.some(({ worked }) => worked)
    const asked =
      needsYou && github && !permission
        ? pullAsk({
            title: pull.title,
            // An update that was only rebased is asked about as before.
            form:
              ended || (close && !close.older) ? (pullRun?.ask ?? null) : null,
            change,
            know: toKnow({
              pull,
              failed: ended ? whyFailed(pullRun!, stuck) : null,
              close: close && !close.older ? close.why : null,
              opinion,
              unchecked,
            }),
            verdict: opinion?.verdict ?? null,
            step,
            close: close !== null && !close.older,
            red,
            green: pull.checks === "passed" && pull.conflicts === false,
            toFix: toFix !== undefined,
            dropped: droppedByRenovate(pull),
            failing: red ? pull.failed : [],
            fixable: pull.ownBranch && pull.fixing,
            hadFixer,
            stuck,
            fixerAsks: holder !== null,
          })
        : null
    // The block is what is asked where the merge would be.
    const ask =
      !asked || !block
        ? asked
        : stuck || asked.recommended.action === "merge"
          ? null
          : {
              ...asked,
              options: asked.options.filter(({ action }) => action !== "merge"),
            }
    const issue = run?.issue ?? null
    const own = holdsBy.get(`${pull.repoId}#${pull.number}`)
    const held =
      issue?.heldAt && issue.status !== "closed"
        ? { by: issue.heldByName, at: issue.heldAt, why: null }
        : own
          ? { by: own.byName, at: own.at, why: own.why }
          : null
    const rests = pullRun ? restsUntil(pullRun, now) : null
    const facts: PullFacts = {
      merged,
      closed,
      held,
      run: pullRun
        ? {
            state: pullRun.state,
            worked: pullRun.worked,
            limited: pullRun.limitedAt !== null,
            limit:
              pullRun.state === "queued" && full.has(pull.repoId)
                ? {
                    repo: shortRepo(pull.repo),
                    places: full.get(pull.repoId)!,
                  }
                : null,
            stopped: pullRun.blockedOn !== null,
            permission: permission !== null,
            stuck: isStuck(pullRun),
            blocked: block !== null,
            waitsForIssue: pullRun.waitingForIssue
              ? `${pullRun.waitingForIssue.app.name} #${pullRun.waitingForIssue.number}`
              : null,
            turn: waitsForTurn(pullRun),
            outside: waitsOutside(pullRun),
            machine: pullWaitsForMachine(pullRun),
            rests: rests !== null,
            since: pullRun.updatedAt,
          }
        : null,
      // Another branch's run, or one from before, says nothing about it.
      fix:
        run && (run.prNumber ?? pull.number) === pull.number
          ? (fixStates.get(run.id) ?? null)
          : null,
      byPerson: opener === "people",
      batch: batchFacts(batch ?? undefined, pull.number),
      needsYou,
      asksMerge: (ask?.recommended.action ?? "merge") === "merge",
      blocked: block !== null,
      draft,
      testing: ["running", "unknown", "cancelled"].includes(pull.checks),
      solves: repairs
        ? "now"
        : alone
          ? (left?.who ?? (spent ? "day_limit" : "now"))
          : updates
            ? carrier
              ? "pull_request"
              : dayOver
                ? "day_limit"
                : "now"
            : judging || starts
              ? judgedOut
                ? "day_limit"
                : "now"
              : null,
      ...(carrier ? { after: afterPull(carrier) } : {}),
      rests: byTime === true,
      looking: opinion?.state === "looking",
      createdAt: new Date(pull.createdAt),
    }
    const state = pullState(facts, fixer)
    const whyYou =
      state.state === "needs_you"
        ? whyPull({
            repo: pull.from,
            care: Boolean(org?.pullCare),
            judges,
            github,
            at: state,
            action: ask?.recommended.action ?? null,
            block,
            stuck: pullRun ? stuckOf(pullRun) : null,
            blockedOn: pullRun?.blockedOn ?? null,
            fix: run ?? null,
            touched: touched ?? null,
            asked: ended && Boolean(pullRun?.ask),
            step: step !== null,
            red,
            ownBranch: pull.ownBranch,
            shared: red && shared(),
            dropped: droppedByRenovate(pull),
            close:
              close && !close.older
                ? { left: leftOpen.get(pullRun?.id ?? "") ?? null }
                : null,
            left: judged?.verdict === "person" ? judged.reason : null,
            tried:
              red &&
              (wasAt(ownRuns, pull.headSha) ||
                !triesOf(ownRuns, pull, false).allowed),
            dayOver,
          })
        : null
    if (alone && !left && !held) conflicting.set(pull, facts)
    if (updates && !held) {
      if (carrier) carried.push(pull)
      // Without its diff nobody knows yet whether another one makes it.
      else if (checksAreIn(pull) && pull.bumps) failingUpdates.push(pull)
    }
    if (judging && !held) passedUpdates.push(pull)
    if (starts && !held) toStart.push(pull)
    const goesOnAt =
      state.reason === "update_age"
        ? rests
        : state.reason === "rule_time"
          ? resting
          : state.state === "waiting" && state.reason === left?.who
            ? left.until
            : null
    return {
      at: state,
      state: stateView(state),
      /** What it changes, in somebody's plain words. */
      change,
      /** Its failing checks and conflicts, in Kaido's words. */
      wrong: merged || closed ? null : wrongWith(pull).join(" ") || null,
      hadFixer,
      /** The card of its open issue asks what this one asks. */
      onIssue:
        run !== undefined &&
        run.issue.status !== "closed" &&
        run.issue.status !== "waiting_reporter" &&
        run.issue.app.archivedAt === null &&
        (holder !== null ||
          (run.state === "pr_for_human" && run.prNumber === pull.number)),
      issue: issue && {
        id: issue.id,
        number: issue.number,
        app: issue.app.name,
        title: issueTitle(issue.title, issue.reports[0]?.text),
        severity: issue.severity,
        kind: issue.kind,
        summary: issue.publicSummary,
        open: issue.status !== "closed",
        withFixer: issue.fixerSince !== null,
      },
      ask,
      whyYou,
      block,
      batch,
      onGithub,
      repoId: pull.repoId,
      repo: pull.repo,
      number: pull.number,
      title: pull.title,
      url: pull.url,
      author: pull.author,
      openedBy: opener,
      draft: pull.draft,
      draftWhy: draft,
      base: pull.base,
      checks: pull.checks,
      conflicts: pull.conflicts,
      merged,
      closed,
      ready: !merged && !closed && waitsFor === null,
      notStarted: notStarted(pull, pull.requiredChecks),
      waitsFor: held?.why ?? waitsFor,
      /** Until what the fixer put it on hold, in its words. Untrusted. */
      heldFor: held?.why ?? null,
      /** When it goes on by itself, where that is known. */
      goesOnAt: goesOnAt?.toISOString() ?? null,
      // One answer for the list, the counts and the card.
      needsYou: state.state === "needs_you",
      hold,
      step,
      // Its rule only says what happens anyway.
      opinion:
        (alone || repairs || updates) && opinion?.byRule ? null : opinion,
      toFix: toFix ? OPINION.fixFirst(toFix.summary ?? "") : null,
      protectedChange:
        touched && !merged && !closed
          ? touched.protectedWhy?.includes(PULL_RUN.beyondConflicts)
            ? PULLS.changes(touched.protectedFiles, touched.protectedWhy)
            : PULLS.protected(touched.protectedFiles, touched.protectedWhy)
          : null,
      needsPerson,
      judged: merged ? null : judged,
      close: close?.why ?? null,
      closeOlder: close?.older ?? false,
      inMain:
        pull.inMain && !merged && !closed
          ? IN_MAIN.note(
              pull.from.pullRequestSnapshot?.mainBranch ?? "main",
              pull.base,
            )
          : null,
      dropped: droppedByRenovate(pull),
      issueNumber: run?.issue.number ?? null,
      fixRun: run
        ? {
            id: run.id,
            number: run.number,
            working: holder !== null,
            merges,
            sessionUrl: run.sessionUrl,
          }
        : null,
      createdAt: pull.createdAt,
      head: pull.headSha,
      ownBranch: pull.ownBranch,
      fixing: pull.fixing,
      github,
      fixer: brief(pullRun, pull.headSha, closed, permission, now),
    }
  })
  const turns = waitingTurns(
    [...conflicting.keys()],
    found.filter(
      (pull, i) => !conflicting.has(pull) && comesFirst(listed[i]!.at, pull),
    ),
    now,
  )
  const inTurn = listed.map((row, i) => {
    const pull = found[i]!
    const turn = turns.get(pull)
    if (!turn) return row
    const at = pullState(
      {
        ...conflicting.get(pull)!,
        solves: "pull_request",
        after: afterPull(turn.number),
      },
      fixer,
    )
    return {
      ...row,
      at,
      state: stateView(at),
      whyYou: null,
      waitsFor: WAITS.solvesAfter(pull.base, turn.number),
      goesOnAt: turn.until.toISOString(),
    }
  })
  const all = inTurn.filter(
    (pull) => number === undefined || pull.number === number,
  )
  const headsOf = (rows: Iterable<Found>) =>
    [...rows].map(({ repoId, number, headSha: head }) => ({
      repoId,
      number,
      head,
    }))
  const behind = headsOf([...turns.keys(), ...carried])
  const toSolve = headsOf(conflicting.keys()).filter(
    (pull) =>
      !behind.some(
        (one) => one.repoId === pull.repoId && one.number === pull.number,
      ),
  )
  all.sort(
    (a, b) =>
      // A merged one keeps its place among those it was pressed in.
      Number(b.ready || b.merged) - Number(a.ready || a.merged) ||
      OPENERS.indexOf(a.openedBy) - OPENERS.indexOf(b.openedBy) ||
      b.createdAt.localeCompare(a.createdAt) ||
      a.repo.localeCompare(b.repo) ||
      b.number - a.number,
  )
  // Its fixer asks on the issue: that question is counted there.
  const forYou = ({ needsYou, fixRun, issue, onIssue }: (typeof all)[number]) =>
    needsYou && !(fixRun?.working && issue?.open) && !(apart && onIssue)
  const isOpen = (pull: (typeof all)[number]) => !pull.merged && !pull.closed
  const matching = all.filter(
    (pull) =>
      (!openedBy || pull.openedBy === openedBy) &&
      (!onlyNeedsYou || forYou(pull)) &&
      (!hideMerged || isOpen(pull)),
  )
  const count = (opener: Opener) =>
    all.filter((pull) => pull.openedBy === opener && isOpen(pull)).length

  return {
    /** Every one that was found, whatever the filter. */
    all,
    items: matching.slice(offset, offset + limit),
    total: matching.filter(isOpen).length,
    ready: matching.filter((pull) => pull.ready).length,
    needYou: matching.filter(forYou).length,
    counts: {
      kaido: count("kaido"),
      people: count("people"),
      bots: count("bots"),
    },
    /** Whose conflicts the fixer is to solve now, unasked (./conflicts). */
    toSolve,
    /** Bots' updates that fail, to be taken up now, unasked (./updates). */
    toUpdate: headsOf(failingUpdates),
    /** Bots' green updates, to be judged now by the rule, unasked. */
    toJudge: headsOf(passedUpdates),
    /** Bots' releases, whose checks are to be started now, unasked. */
    toStart: headsOf(toStart),
    /**
     * Those that wait until another one is merged: their conflicts would come
     * back (./turns), or it makes the same update.
     */
    behind,
    repositories: repos.map((repo) => ({
      id: repo.id,
      fullName: repo.fullName,
    })),
    unreadable: chosen.flatMap(({ fullName, pullRequestSnapshot: row }) =>
      row?.error
        ? [
            {
              repo: fullName,
              message: row.error,
              readAt: row.readAt?.toISOString() ?? null,
            },
          ]
        : [],
    ),
    notReadYet: chosen
      .filter(({ pullRequestSnapshot: row }) => !row?.readAt && !row?.error)
      .map((repo) => repo.fullName),
    truncated: chosen
      .filter((repo) => repo.pullRequestSnapshot?.truncated)
      .map((repo) => repo.fullName),
  }
}

export type PullRow = Awaited<ReturnType<typeof listOpenPulls>>["all"][number]
