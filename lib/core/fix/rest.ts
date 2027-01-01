import type { Db } from "@/lib/db"
import type {
  FindingHold,
  FixRun,
  Issue,
  Repo,
} from "@/lib/generated/prisma/client"

import { namesRepo, sameRepo } from "@/lib/core/repos/reads"

import { readByHand, readStillOpen } from "./note"
import { UNFINISHED_STATES } from "./states"

/**
 * What a merged fix leaves of its issue. A merge closes the issue, unless the
 * session answered in its note that a part is left, or asked for a change in
 * another repository that nobody has as an issue. Then a person decides
 * (`review/try-again.ts`). These are a session's words: they keep an issue open
 * and start nothing here. A part that belongs in another repository of the app
 * is handed over there (`handover.ts`), where that needs no person. Where only a
 * person can do what is left, they are asked whether it is done, and who waits
 * for the issue goes on with what is merged (`byHandSince`).
 */
export type Rest = {
  /** In the session's words. */
  open: string | null
  /** The steps, where only a person can do what is open. */
  byHand: string | null
  /** A change that the fix needs elsewhere, and that stayed on the run. */
  change: { repository: string; title: string } | null
  /** Why that one is not filed. */
  held: FindingHold | null
  /** All that stayed on the run. */
  unfiled: number
  /** Another repository that `open` names: it goes on there. */
  place: Repo | null
  /** The issue had no fix there yet, and nothing else may be the same. */
  mayGoOn: boolean
  /** Issues the run filed, one of which may be what is open. */
  filed: number[]
}

/** The other repositories of the organization that a session's words name. */
async function placesIn(
  db: Db,
  run: Pick<FixRun, "orgId" | "repoId">,
  words: string,
): Promise<Repo[]> {
  const repos = await db.repo.findMany({
    where: {
      orgId: run.orgId,
      id: { not: run.repoId },
      connection: { provider: "github" },
    },
    orderBy: { fullName: "asc" },
  })
  return repos.filter((repo) => namesRepo(words, repo.fullName))
}

/** Null: it is solved, as far as its session said. */
export async function restOf(
  db: Db,
  run: Pick<
    FixRun,
    "id" | "orgId" | "issueId" | "repoId" | "state" | "mergeNote"
  >,
): Promise<Rest | null> {
  if (run.state !== "merged") return null
  const held = await db.fixerFinding.findMany({
    where: {
      fixRunId: run.id,
      issueId: null,
      held: { not: null },
      droppedAt: null,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })
  const said = readStillOpen(run.mergeNote)
  const byHand = readByHand(run.mergeNote)
  // No fix there could do it either.
  const places = said && !byHand ? await placesIn(db, run, said) : []
  const asked = await db.fixerFinding.findMany({
    where: { fixRun: { issueId: run.issueId }, issueId: { not: null } },
    include: { issue: { select: { number: true, status: true } } },
  })
  // What it says is open there has an issue of its own already: once is enough.
  const left = places.filter(
    (place) =>
      !asked.some(
        ({ repository, aside }) =>
          repository !== null && !aside && sameRepo(repository, place.fullName),
      ),
  )
  const open = places.length > 0 && left.length === 0 ? null : said
  const place = left[0] ?? null
  const filed = asked.flatMap(({ fixRunId, repository, target, issue }) =>
    fixRunId === run.id &&
    repository === null &&
    target === "app" &&
    issue!.status !== "closed"
      ? [issue!.number]
      : [],
  )
  const tried =
    place &&
    (await db.fixRun.count({
      where: { issueId: run.issueId, repoId: place.id, reproduceOnly: false },
    }))
  // Without the ones that belong there and the fix does without, and those a
  // person had it go on without.
  const needed = held.find(
    ({ repository, aside, wait }) => repository !== null && !aside && !wait,
  )
  if (!open && !needed) return null
  return {
    open,
    byHand,
    change: needed
      ? { repository: needed.repository!, title: needed.title }
      : null,
    held: needed?.held ?? null,
    unfiled: held.length,
    place,
    mayGoOn: left.length === 1 && tried === 0 && filed.length === 0,
    filed: place ? filed : [],
  }
}

const lastOf = (db: Db, issueId: string) =>
  db.fixRun.findFirst({
    where: { issueId, reproduceOnly: false },
    orderBy: { number: "desc" },
  })

/** The steps for a person that the issue's merged fix left. */
export async function stepsOf(db: Db, issueId: string): Promise<string | null> {
  const run = await lastOf(db, issueId)
  return run?.state === "merged" ? readByHand(run.mergeNote) : null
}

/**
 * Since when only a step by a person is left of an open issue: its last fix is
 * merged, and nothing is left for a fixer. Null: it is not so.
 */
export async function byHandSince(
  db: Db,
  issue: Pick<Issue, "id" | "status" | "openedAt">,
): Promise<Date | null> {
  if (issue.status === "closed") return null
  const run = await lastOf(db, issue.id)
  const since = run?.state === "merged" ? run.finishedAt : null
  // Opened again since: that merge did not solve it.
  if (!since || (issue.openedAt && since <= issue.openedAt)) return null
  const rest = await restOf(db, run!)
  if (!rest?.byHand || rest.change) return null
  const others = await db.fixRun.count({
    where: {
      issueId: issue.id,
      reproduceOnly: false,
      state: { in: UNFINISHED_STATES },
    },
  })
  return others > 0 ? null : since
}

/**
 * What the issue's last merged fix left open, for the task of the next one. A
 * trusted run takes only what was written from reports that are still trusted.
 */
export async function leftBefore(
  db: Db,
  run: Pick<FixRun, "id" | "issueId" | "repoId" | "trustedPerson">,
  trustedReportIds: string[] | null,
): Promise<{ words: string; elsewhere: boolean } | null> {
  const last = await db.fixRun.findFirst({
    where: {
      issueId: run.issueId,
      id: { not: run.id },
      reproduceOnly: false,
      state: "merged",
    },
    orderBy: { number: "desc" },
  })
  if (!last || !mayRead(run, last, trustedReportIds)) return null
  const words = readStillOpen(last.mergeNote)
  return words ? { words, elsewhere: last.repoId !== run.repoId } : null
}

/** Whether a run's task may have what an earlier one's session wrote. */
export const mayRead = (
  run: Pick<FixRun, "trustedPerson">,
  from: Pick<FixRun, "trustedPerson" | "trustedReportIds">,
  trustedReportIds: string[] | null,
): boolean =>
  run.trustedPerson === null ||
  (from.trustedPerson !== null &&
    from.trustedReportIds.every((id) => trustedReportIds?.includes(id)))
