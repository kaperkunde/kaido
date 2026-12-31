import { movesTo } from "@/lib/core/issues/move"
import { namesRepo, sameRepo } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { FixRun, Repo } from "@/lib/generated/prisma/client"
import { HANDOVER } from "@/lib/strings/findings"

import { readAbandon } from "./abandon"
import { readAsk } from "./ask"
import { changeableRepo, changeTarget, ownPlace } from "./companion"
import { readsPublic, type Told } from "./findings"
import { readStillOpen } from "./note"
import { fromTrusted } from "./origin"

/**
 * A session that finds its whole issue belongs in another repository gives it
 * away: a change asked for there (`companion.ts`) with `Whole: yes`. Where the
 * issue's app uses that repository, the issue itself goes there: the run ends,
 * and the fix for it is a new run like any other. Where another app uses it, a
 * person is asked whether the issue moves to that app (`issues/move.ts`). Else
 * it stays an ordinary change: an issue of its own there, for which this one
 * waits. Where fixing is off there, a person is asked to turn it on first.
 *
 * What a merged fix leaves for another repository of its app goes there in the
 * same way (`rest.ts`).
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

const askedMove = (run: Pick<FixRun, "abandonNote">) => {
  const [first = ""] = (run.abandonNote ?? "").split("\n")
  return first.startsWith(MOVE_MARK)
    ? first.slice(MOVE_MARK.length).trim()
    : null
}

export type Move = {
  repoId: string
  name: string
  /** Null: the issue's own app uses it. */
  app: string | null
  /** Fixing is off there: a person has to turn it on first. */
  off: boolean
}

/** Where a run that waits would have its issue moved, while that can be. */
export async function wantsMove(
  db: Db,
  run: Pick<FixRun, "orgId" | "issueId" | "state" | "abandonNote">,
): Promise<Move | null> {
  const name = run.state === "paused" ? askedMove(run) : null
  if (!name) return null
  const { repo } = await changeTarget(db, run.orgId, name)
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { id: true, orgId: true, appId: true },
  })
  if (!repo) return null
  const move = await movesTo(db, issue, repo.id, true)
  return {
    repoId: repo.id,
    name: repo.fullName,
    app: move?.app ?? null,
    off: !repo.fixingEnabled,
  }
}

/**
 * What a session that goes on hears of a repository it asked for in vain, so
 * that it does not ask the same again. Null: nothing is in the way there.
 */
export async function blockedWords(
  db: Db,
  run: Pick<FixRun, "id" | "orgId" | "abandonNote">,
): Promise<string | null> {
  const held = await db.fixerFinding.findMany({
    where: {
      fixRunId: run.id,
      held: { in: ["no_repo", "private"] },
      wait: true,
      issueId: null,
    },
    select: { repository: true },
  })
  const names = [askedMove(run), ...held.map((row) => row.repository)]
  const reasons = new Set<string>()
  for (const name of names) {
    const reason = name && (await changeTarget(db, run.orgId, name)).reason
    if (reason) reasons.add(reason)
  }
  return reasons.size > 0 ? HANDOVER.blocked([...reasons]) : null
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

/** Whether a run gave its issue, or what it left of it, to this repository. */
function gaveTo(
  run: Pick<FixRun, "repoId" | "state" | "abandonNote" | "mergeNote">,
  target: Pick<Repo, "id" | "fullName">,
): boolean {
  const read = readNoteOf(run)
  if (read) return sameRepo(target.fullName, read.name)
  return (
    run.state === "merged" &&
    run.repoId !== target.id &&
    namesRepo(readStillOpen(run.mergeNote) ?? "", target.fullName)
  )
}

/**
 * Whether the issue's last run gave it to `repoId`, and then why a person
 * approves a fix there. The session has read public text, so as for any change
 * in another repository it starts alone only in one of the issue's app, or one
 * an admin approved ahead (`Repo.companions`), where it all began with somebody
 * trusted and nothing private can come along. `except`: the run that is about to start there. `by`:
 * the run that gave it.
 */
export async function handedOver(
  db: Db,
  issueId: string,
  repoId: string,
  except?: string,
): Promise<{ by: string; needsPerson: string | null } | null> {
  const run = await latest(db, issueId, except)
  if (!run) return null
  const target = await db.repo.findUnique({ where: { id: repoId } })
  if (!target || !gaveTo(run, target)) return null
  const { appId } = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: { appId: true },
  })
  const free =
    (run.repo.companions.some((name) => sameRepo(name, target.fullName)) ||
      (await ownPlace(db, repoId, appId))) &&
    (target.private === true || (await readsPublic(db, { fix: run }))) &&
    (await fromTrusted(db, issueId))
  return { by: run.id, needsPerson: free ? null : HANDOVER.approval }
}
