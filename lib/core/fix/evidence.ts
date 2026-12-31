import type { Db } from "@/lib/db"
import type {
  FixRun,
  Prisma,
  PullRun,
  Repo,
} from "@/lib/generated/prisma/client"
import { EVIDENCE } from "@/lib/strings/evidence"

import { oneLine } from "./claude-sessions"
import { onConfidential, readsPublic } from "./findings"
import { fromTrusted } from "./origin"
import { timelineOf } from "./store"

/**
 * What Kaido holds beside the text of the reports, for a fix's task: what an
 * app sent along with one, and the timelines of the runs that the team points
 * to or that the fixer filed the issue in. A session can open none of it, and
 * would else guess what it says. Its words are untrusted.
 */
export type Evidence = {
  shown: { label: string; text: string }[]
  /** What is pointed to and may not go in, in Kaido's words. */
  withheld: string[]
  /** It has words that only the team could read so far. */
  internal: boolean
}

/** Runs in one task. */
const RUNS_MAX = 3
const DETAIL_MAX = 300

type Run =
  { fix: FixRun; pull?: undefined } | { pull: PullRun; fix?: undefined }

/** The ways Kaido itself names a run: in words, in a session's title, a link. */
const BY_NUMBER =
  /\bfix run #?(\d{1,9})\b|\bKaido issue #?\d+ \(run #?(\d{1,9})\)/gi
const BY_LINK = /\/fix-runs\/(pulls\/)?([a-z0-9]{20,40})\b/g

type Cited = { number: number } | { fix: string } | { pull: string }

export function citedRuns(texts: string[]): Cited[] {
  const found = new Map<string, Cited>()
  for (const text of texts) {
    for (const [, inWords, inTitle] of text.matchAll(BY_NUMBER)) {
      const number = Number(inWords ?? inTitle)
      found.set(`${number}`, { number })
    }
    for (const [, pull, id] of text.matchAll(BY_LINK)) {
      found.set(id!, pull ? { pull: id! } : { fix: id! })
    }
  }
  return [...found.values()]
}

/**
 * Null: not in this organization. Numbers are per organization, and a report
 * about Kaido can come from another one: so a timeline names its issue.
 */
async function find(db: Db, orgId: string, cited: Cited): Promise<Run | null> {
  if ("pull" in cited) {
    const where = { id: cited.pull, orgId }
    const pull = await db.pullRun.findFirst({ where })
    return pull && { pull }
  }
  const where =
    "fix" in cited ? { id: cited.fix, orgId } : { number: cited.number, orgId }
  const fix = await db.fixRun.findFirst({ where })
  return fix && { fix }
}

const nameOf = ({ fix, pull }: Run) =>
  fix ? EVIDENCE.fixRun(fix.number) : EVIDENCE.pullRun(pull.prNumber)

/** Oldest first. Without `details` it holds only Kaido's own words. */
function timeline(
  { fix, pull }: Run,
  details: boolean,
  issue: number | null,
): string {
  const run = fix ?? pull
  return [
    ...timelineOf(run).map(({ at, event, detail }) =>
      details && detail
        ? `${at} ${event}: ${oneLine(detail, DETAIL_MAX)}`
        : `${at} ${event}`,
    ),
    `State: ${run.state}${issue ? `, for Kaido issue ${issue}` : ""}`,
    ...(details && run.error
      ? [`Error: ${oneLine(run.error, DETAIL_MAX)}`]
      : []),
  ].join("\n")
}

const contextOf = (metadata: Prisma.JsonValue): string =>
  metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? Object.entries(metadata)
        .map(([key, value]) => `${key}: ${value}`)
        .join("\n")
    : ""

export async function evidenceFor(
  db: Db,
  run: FixRun,
  {
    repo,
    reports,
    teamWords,
    trusted,
  }: {
    repo: Pick<Repo, "private">
    /** Those in the task, oldest first. */
    reports: { channel: string; metadata: Prisma.JsonValue }[]
    /** What admins wrote. Nobody else's words fetch a run. */
    teamWords: string[]
    /** Only what trusted people wrote goes in. */
    trusted: boolean
  },
): Promise<Evidence> {
  const shown: Evidence["shown"] = []
  const withheld: string[] = []

  const seen = new Set([run.id])
  let runs = 0
  const add = async (found: Run) => {
    const { id } = found.fix ?? found.pull
    if (seen.has(id)) return
    seen.add(id)
    // What its session read must not leave by way of this one's.
    const open =
      runs < RUNS_MAX &&
      (found.fix?.issueId === run.issueId ||
        !(await onConfidential(db, found))) &&
      (repo.private === true || (await readsPublic(db, found)))
    if (!open) {
      withheld.push(nameOf(found))
      return
    }
    runs++
    const details =
      !trusted || (found.fix ? await fromTrusted(db, found.fix.issueId) : false)
    const issue =
      found.fix &&
      (await db.issue.findUnique({
        where: { id: found.fix.issueId },
        select: { number: true },
      }))
    shown.push({
      label: EVIDENCE.timeline(nameOf(found)),
      text: timeline(found, details, issue?.number ?? null),
    })
  }

  for (const cited of citedRuns(teamWords)) {
    const found = await find(db, run.orgId, cited)
    if (found) await add(found)
    else if ("number" in cited) withheld.push(EVIDENCE.fixRun(cited.number))
  }
  const filedIn = await db.fixerFinding.findMany({
    where: { issueId: run.issueId, orgId: run.orgId },
    orderBy: { createdAt: "asc" },
    include: { fixRun: true, pullRun: true },
    take: RUNS_MAX,
  })
  for (const { fixRun, pullRun } of filedIn) {
    if (fixRun) await add({ fix: fixRun })
    else if (pullRun) await add({ pull: pullRun })
  }

  if (!trusted) {
    // The task numbers them so: the first, then from the newest back.
    const [first, ...later] = reports
    const numbered = first ? [first, ...later.reverse()] : []
    for (const [index, { channel, metadata }] of numbered.entries()) {
      const text = channel === "api" ? contextOf(metadata) : ""
      if (text) shown.push({ label: EVIDENCE.context(index), text })
    }
  }
  return { shown, withheld: withheld.slice(0, 5), internal: runs > 0 }
}
