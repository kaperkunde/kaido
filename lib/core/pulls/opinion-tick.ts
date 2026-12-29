import { saidBefore } from "@/lib/core/chat/messages"
import { llmConfigProblem, modelFor } from "@kaperkunde/ai"
import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { forgeFor } from "@/lib/core/forge"
import { ModelError, safeWords } from "@/lib/core/model/failure"
import { modelStop } from "@/lib/core/model/state"
import { llmConfig, reviewRunner } from "@/lib/core/review/llm"
import type { Db } from "@/lib/db"
import type { PullOpinion } from "@/lib/generated/prisma/client"
import { OPINION } from "@/lib/strings/pulls"

import { databaseMoves } from "./database"
import { listOpenPulls } from "./list"
import { modelPaused } from "./opinion"
import {
  askOpinion,
  changedPackages,
  diffKey,
  opinionMessage,
} from "./opinion-ask"
import { markPullsStale } from "./read"
import { storedPulls } from "./snapshot"
import { findUses } from "./uses"

/**
 * Asks the reviewer's model about each open pull request that no fixed rule
 * decides, once for each head commit. Like the reviewer: one at a time, and it
 * stops where the model fails several times in a row.
 */

const MINUTE = 60_000
/** After a failure, and for a pass that died while it asked. */
const AGAIN_MS = 10 * MINUTE
/** How long nobody is asked once the usage is out. */
const PAUSE_MS = 15 * MINUTE
const MAX_TRIES = 3
/**
 * What is left of them once the model works again: fewer than count as a stop
 * (model/state.ts), so that one it can never answer comes to an end.
 */
const TRIES_AFTER_STOP = 2
const FAILURES_IN_A_ROW = 3
const PER_PASS = 10

type Item = Awaited<ReturnType<typeof listOpenPulls>>["items"][number]
type Model = { runModel: ReturnType<typeof reviewRunner>; model: string }

const keyOf = (pull: Pick<Item, "repoId" | "number" | "head" | "base">) => ({
  repoId: pull.repoId,
  prNumber: pull.number,
  headSha: pull.head,
  baseRef: pull.base,
})

/** Takes it for this pass, or null where it is not its turn. */
async function claim(
  db: Db,
  pull: Item,
  now: Date,
): Promise<PullOpinion | null> {
  const key = keyOf(pull)
  await db.pullOpinion.createMany({ data: key, skipDuplicates: true })
  const row = await db.pullOpinion.findUniqueOrThrow({
    where: { repoId_prNumber_headSha_baseRef: key },
  })
  if (!row.pending || (row.retryAt && row.retryAt > now)) return null
  const { count } = await db.pullOpinion.updateMany({
    where: { id: row.id, pending: true, retryAt: row.retryAt },
    data: { retryAt: new Date(now.getTime() + AGAIN_MS), limited: false },
  })
  return count === 1 ? row : null
}

/** "changed": what is stored is older than what the forge has. */
async function lookAt(
  db: Db,
  pull: Item,
  row: PullOpinion,
  { runModel, model }: Model,
  now: Date,
): Promise<"done" | "changed" | "failed"> {
  const save = (
    {
      verdict,
      summary,
      step,
      question,
    }: Pick<PullOpinion, "verdict" | "summary" | "step" | "question">,
    diff: string | null,
  ) =>
    db.pullOpinion.update({
      where: { id: row.id },
      data: {
        verdict,
        summary,
        step,
        question,
        diff,
        madeAt: now,
        pending: false,
        retryAt: null,
        tries: 0,
      },
    })
  const linked = await forgeFor(db, pull.repoId)
  if (!linked.ok) return "failed"
  const { forge, repo } = linked
  const found = await forge.getPullRequest(repo, pull.number)
  if (!found.ok) return "failed"
  const pr = found.pullRequest
  if (
    pr.state !== "open" ||
    pr.draft ||
    pr.headSha !== pull.head ||
    pr.base !== pull.base
  ) {
    return "changed"
  }
  const changed = await forge.readPullFiles(repo, pull.number)
  if (!changed.ok) return "failed"
  const { files } = changed
  // A fixed rule decides it, once the list has read the diff too.
  if (databaseMoves(files).length > 0) return "changed"

  const change = diffKey(files)
  const snapshot = await db.pullRequestSnapshot.findUnique({
    where: { repoId: pull.repoId },
  })
  const stored = storedPulls(snapshot?.items).find(
    (item) => item.number === pull.number && item.headSha === pull.head,
  )
  /** A bot rebased it: what was said of the same change still holds. */
  const takeOver = async (diff: string | null): Promise<boolean> => {
    if (row.verdict || !diff || !stored || stored.headByPerson) return false
    const same = await db.pullOpinion.findFirst({
      where: {
        repoId: pull.repoId,
        prNumber: pull.number,
        baseRef: pull.base,
        diff,
        verdict: { not: null },
        pending: false,
        tries: 0,
      },
      orderBy: { madeAt: "desc" },
    })
    if (same) await save(same, diff)
    return same !== null
  }
  if (await takeOver(change)) return "done"

  const uses = await findUses(forge, repo, pr.base, changedPackages(files))
  const unchecked = uses.some(({ state }) => state === "unknown")
  // Under a key of its own: it holds only while the check still fails.
  const diff = unchecked && change ? `unchecked:${change}` : change
  if (unchecked && (await takeOver(diff))) return "done"
  const { orgId } = await db.repo.findUniqueOrThrow({
    where: { id: row.repoId },
    select: { orgId: true },
  })
  const said = await askOpinion(
    runModel,
    model,
    opinionMessage({
      title: pr.title,
      body: pr.body ?? "",
      author: pr.author,
      isBot: stored?.isBot ?? false,
      head: pr.head,
      base: pr.base,
      files,
      uses,
      said: await saidBefore(
        db,
        { orgId, pull: { repoId: row.repoId, number: row.prNumber } },
        { persons: true },
      ),
    }),
    unchecked,
  )
  if (!said) return "failed"
  await save(said, diff)
  return "done"
}

/**
 * No new one could be made, so what was said before, also of older commits,
 * ends without a mark of its age. Only a step stays, as it holds a merge that
 * could do harm.
 */
const dropOld = (db: Db, { repoId, prNumber }: PullOpinion) =>
  db.pullOpinion.updateMany({
    where: { repoId, prNumber, verdict: { not: "step" } },
    data: { verdict: null, summary: null, diff: null, madeAt: null },
  })

/** Given up while the model was stopped: to be made once it works. */
const GIVEN_UP_IN_STOP = { pending: false, limited: true }

/** The model works again: what was given up in its stop has its turn. */
async function takeUpAgain(db: Db): Promise<void> {
  if (await modelStop(db)) return
  await db.pullOpinion.updateMany({
    where: GIVEN_UP_IN_STOP,
    data: {
      pending: true,
      limited: false,
      retryAt: null,
      tries: MAX_TRIES - TRIES_AFTER_STOP,
    },
  })
}

/** One pass over every organization. Returns how many it looked at. */
export async function lookOverPulls(db: Db, at?: Date): Promise<number> {
  const clock = () => at ?? new Date()
  const config = llmConfig()
  if (!config.enabled || llmConfigProblem(config)) return 0
  if (await modelPaused(db, clock())) return 0
  await takeUpAgain(db)
  const runModel = reviewRunner(db, config)
  const orgs = await db.organization.findMany({
    where: { repos: { some: { pullRequestSnapshot: { isNot: null } } } },
    select: { id: true, model: true },
  })
  let looked = 0
  let failures = 0
  for (const org of orgs) {
    const { items } = await listOpenPulls(
      db,
      org.id,
      { limit: Infinity },
      clock(),
    )
    const model = { runModel, model: modelFor(org.model, config) }
    for (const pull of items) {
      if (pull.opinion?.state !== "looking") continue
      if (looked >= PER_PASS) return looked
      const row = await claim(db, pull, clock())
      if (!row) continue
      looked++
      let came: Awaited<ReturnType<typeof lookAt>>
      let modelFailed = false
      try {
        came = await lookAt(db, pull, row, model, clock())
        if (came === "done") failures = 0
      } catch (error) {
        if (error instanceof ModelError && error.noRoom) {
          await db.pullOpinion.update({
            where: { id: row.id },
            data: {
              limited: true,
              retryAt: new Date(clock().getTime() + PAUSE_MS),
            },
          })
          return looked
        }
        console.error(
          `[pulls] the model could not be asked: ${safeWords(error)}`,
        )
        came = "failed"
        modelFailed = error instanceof ModelError
        failures++
      }
      if (came === "changed") {
        await db.pullOpinion.update({
          where: { id: row.id },
          data: { retryAt: new Date(clock().getTime() + MINUTE) },
        })
        await markPullsStale(db, pull.repoId, clock())
      }
      if (came === "failed") {
        const tries = row.tries + 1
        const over = tries >= MAX_TRIES
        await db.pullOpinion.update({
          where: { id: row.id },
          data: {
            tries,
            pending: !over,
            ...(over && modelFailed && (await modelStop(db))
              ? { ...GIVEN_UP_IN_STOP, retryAt: null }
              : {}),
          },
        })
        if (over) await dropOld(db, row)
      }
      if (failures >= FAILURES_IN_A_ROW) return looked
    }
  }
  return looked
}

let running = false

/** Once a minute. In the background: the other areas do not wait for a model. */
export async function tick(db: Db): Promise<string> {
  if (running) return "at work"
  running = true
  void lookOverPulls(db)
    .catch((error) =>
      console.error(
        "[pulls] looking over them failed",
        error instanceof Error ? error.name : "error",
      ),
    )
    .finally(() => {
      running = false
    })
  return "started"
}

/**
 * A person asks for a new one. What it said before holds until then, or until
 * none could be made.
 */
export async function askAgain(
  db: Db,
  input: { orgId: string; repoId: string; number: number; now: Date },
): Promise<Result<{ already: boolean }>> {
  const config = llmConfig()
  if (!config.enabled) return fail("UNAVAILABLE", OPINION.noModel)
  const { items } = await listOpenPulls(
    db,
    input.orgId,
    { repoId: input.repoId, number: input.number, hideMerged: true },
    input.now,
  )
  const [pull] = items
  if (!pull) return fail("NOT_FOUND", OPINION.notOpen)
  if (pull.draft) return fail("CONFLICT", OPINION.draft)
  if (!pull.opinion || pull.opinion.byRule) {
    return fail("CONFLICT", OPINION.byRule)
  }
  if (pull.opinion.state === "looking" || pull.opinion.state === "paused") {
    return ok({ already: true })
  }
  await db.pullOpinion.updateMany({
    where: keyOf(pull),
    data: { pending: true, tries: 0, retryAt: null },
  })
  return ok({ already: false })
}
