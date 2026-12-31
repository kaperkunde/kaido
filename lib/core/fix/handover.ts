import { movesTo } from "@/lib/core/issues/move"
import { sameRepo } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { FixRun, Repo } from "@/lib/generated/prisma/client"
import { HANDOVER } from "@/lib/strings/findings"

import { readAbandon } from "./abandon"
import { readAsk } from "./ask"
import { changeableRepo, changeTarget } from "./companion"
import { readsPublic, type Told } from "./findings"
import { fromTrusted } from "./origin"

/**
 * A session that finds its whole issue belongs in another repository gives it
 * away: a change asked for there (`companion.ts`) with `Whole: yes`. Where the
 * issue's app uses that repository, the issue itself goes there: the run ends,
 * and the fix for it is a new run like any other. Where another app uses it, a
 * person is asked whether the issue moves to that app (`issues/move.ts`). Else
 * it stays an ordinary change: an issue of its own there, for which this one
 * waits.
 */

/** Kaido writes it ahead of the note of a run that gave its issue away. */
const MARK = "KAIDO-HANDOVER:"

export type Handover = {
  /** What is still to be filed. */
  told: Told[]
  /** What the session wrote for the other repository, if it is not filed. */
  words: string | null
  /** The repository that gets the issue. Null: a person is asked, as usual. */
  to: string | null
  /** A person must approve changing apps or enabling fixing. */
  move: string | null
}

const latest = (db: Db, issueId: string, except?: string) =>
  db.fixRun.findFirst({
    where: {
      issueId,
      reproduceOnly: false,
      ...(except ? { id: { not: except } } : {}),
    },
    orderBy: { number: "desc" },
    include: { repo: true },
  })

/** What becomes of an issue its session says belongs elsewhere as a whole. */
export async function readHandover(
  db: Db,
  run: FixRun,
  told: Told[],
  message: string | undefined,
): Promise<Handover> {
  const whole = told.find((one) => one.whole && one.repository)
  const asIs = { told, words: null, to: null, move: null }
  if (
    !whole ||
    run.reproduceOnly ||
    // Part of it is done here, and has to land or be closed first.
    run.prNumber !== null ||
    readAbandon(message)?.reason !== "needs_person"
  ) {
    return asIs
  }
  const { repo } = await changeTarget(db, run.orgId, whole.repository!)
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { id: true, orgId: true, appId: true },
  })
  if (!repo || repo.id === run.repoId) return asIs
  const others = !repo.apps.some((link) => link.appId === issue.appId)
  const ask = others || !repo.fixingEnabled
  // Tried there before: two sessions could send it back and forth for ever.
  const tried = await db.fixRun.count({
    where: { issueId: run.issueId, repoId: repo.id, reproduceOnly: false },
  })
  if (ask && tried > 0) return asIs
  return {
    told: told.filter((one) => one !== whole),
    words: `${whole.title}\n${whole.body}`,
    to: tried > 0 || ask ? null : repo.fullName,
    move: ask ? repo.fullName : null,
  }
}

/** Ahead of the note of a run that asks a person to approve a move. */
const MOVE_MARK = "KAIDO-MOVE:"

export const moveNote = (to: string, note: string) =>
  `${MOVE_MARK} ${to}\n${note}`

/** Where a run that waits would have its issue moved, while that can be. */
export async function wantsMove(
  db: Db,
  run: Pick<FixRun, "orgId" | "issueId" | "state" | "abandonNote">,
): Promise<{ repoId: string; app: string; disabled?: string } | null> {
  const [first = ""] = (run.abandonNote ?? "").split("\n")
  if (run.state !== "paused" || !first.startsWith(MOVE_MARK)) return null
  const name = first.slice(MOVE_MARK.length).trim()
  const { repo } = await changeTarget(db, run.orgId, name)
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { id: true, orgId: true, appId: true },
  })
  if (!repo) return null
  const move = await movesTo(db, issue, repo.id, true)
  return repo.fixingEnabled
    ? move
    : { repoId: repo.id, app: move?.app ?? "", disabled: repo.fullName }
}

/** The note of a run that ends so, for the session that takes over. */
export const handoverNote = (to: string, note: string) =>
  `${MARK} ${to}\n${note}`

const readNoteOf = (run: Pick<FixRun, "state" | "abandonNote">) => {
  const [first = "", ...rest] = (readAsk(run.abandonNote).note ?? "").split(
    "\n",
  )
  return run.state === "abandoned" && first.startsWith(MARK)
    ? { name: first.slice(MARK.length).trim(), words: rest.join(" ") }
    : null
}

/** Where a run that ended gave its issue, while that can be fixed. */
export async function givenTo(
  db: Db,
  run: Pick<FixRun, "orgId" | "state" | "abandonNote">,
): Promise<{ repo: Repo; words: string } | null> {
  const read = readNoteOf(run)
  const repo = read && (await changeableRepo(db, run.orgId, read.name))
  return repo ? { repo, words: read.words } : null
}

/**
 * Whether the issue's last run gave it to `repoId`, and then why a person
 * approves a fix there. The session has read public text, so as for any change
 * in another repository only an admin's approval ahead (`Repo.companions`)
 * lets it start alone, where it all began with somebody trusted and nothing
 * private can come along. `except`: the run that is about to start there. `by`:
 * the run that gave it.
 */
export async function handedOver(
  db: Db,
  issueId: string,
  repoId: string,
  except?: string,
): Promise<{ by: string; needsPerson: string | null } | null> {
  const run = await latest(db, issueId, except)
  const read = run && readNoteOf(run)
  if (!read) return null
  const target = await db.repo.findUnique({ where: { id: repoId } })
  if (!target || !sameRepo(target.fullName, read.name)) return null
  const free =
    run.repo.companions.some((name) => sameRepo(name, target.fullName)) &&
    (target.private === true || (await readsPublic(db, { fix: run }))) &&
    (await fromTrusted(db, issueId))
  return { by: run.id, needsPerson: free ? null : HANDOVER.approval }
}
