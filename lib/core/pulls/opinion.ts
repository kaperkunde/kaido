import { oneLine } from "@/lib/core/fix/claude-sessions"
import { scrub } from "@/lib/core/fix/scrub"
import { outOfBudgetUntil } from "@/lib/core/model/state"
import type { Db } from "@/lib/db"
import type { PullOpinion, PullVerdict } from "@/lib/generated/prisma/client"
import { CLOSE, OPINION } from "@/lib/strings/pulls"

import { droppedByRenovate } from "./dropped"
import type { StoredPull } from "./snapshot"

/**
 * What Kaido recommends for an open pull request: fixed rules first, then what
 * the model said of this very commit (./opinion-tick). It advises people. It
 * holds every merge that nobody confirmed against it by one way only: ./hold.
 */

/** `person` is an answer to "who decides", not to "what to do". */
export type Advice = Exclude<PullVerdict, "person">

export type Said = Pick<PullOpinion, "verdict" | "summary" | "step"> &
  Partial<Pick<PullOpinion, "question">>

type Row = Pick<
  PullOpinion,
  | "headSha"
  | "baseRef"
  | "verdict"
  | "summary"
  | "step"
  | "madeAt"
  | "pending"
  | "tries"
>

export type Opinion = {
  /** paused: it waits until the model has room again. */
  state: "made" | "looking" | "paused" | "failed"
  verdict: Advice | null
  /** Untrusted words, cleaned: plain text without links. */
  summary: string | null
  /** The model did not make it. */
  byRule: boolean
}

/** The one for the current commit, else the newest: it holds until then. */
export function lastSaid<T extends Pick<Row, "headSha" | "madeAt">>(
  made: T[],
  head: string,
): T | null {
  const newest = made.toSorted((a, b) => +(b.madeAt ?? 0) - +(a.madeAt ?? 0))
  return newest.find((row) => row.headSha === head) ?? newest[0] ?? null
}

const LINK = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/gi

/** The model's words as they are kept: one line, no links and no secrets. */
export const plainWords = (text: string, max: number) =>
  oneLine(
    scrub(text.slice(0, 4000))
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(LINK, ""),
    max,
  )

/** What it changes for people; notes from before that line have the cause. */
const WHAT = [/^What:\s*(.+)$/m, /^Cause:\s*(.+)$/m]

type OwnRun = {
  state: string
  headSha: string | null
  mergeNote: string | null
  outcome: string | null
}

/** What a fix run of Kaido's says that its pull request changes. */
export function ownChange(run: OwnRun, head: string): string | null {
  const note = run.mergeNote
  if (run.headSha !== head || !note) return null
  const what = WHAT.map((line) => line.exec(note)?.[1]).find(Boolean)
  return what ? plainWords(what, 400) : null
}

/** The same, and why it did not merge by itself. */
export function ownWords(run: OwnRun, head: string): string | null {
  if (run.headSha !== head || !run.mergeNote) return null
  return plainWords(
    [
      ownChange(run, head) ?? OPINION.ownFix,
      // Why it did not merge by itself.
      run.state === "pr_for_human" ? run.outcome : null,
    ]
      .filter(Boolean)
      .join(" "),
    400,
  )
}

export function recommend(
  pull: StoredPull,
  around: {
    /** A step that the diff or the fixer names (./hold). */
    step: string | null
    /** The fixer looked at this commit and says to close it. */
    close: string | null
    /** The note of the fix run that made it. */
    own: string | null
    /** Why its fix run stopped, where that was a failure in a batch. */
    failedInBatch: string | null
    /** What the model was asked, on any commit. */
    rows: Row[]
    model: "on" | "paused" | "off"
  },
): Opinion | null {
  const rule = (verdict: Advice, summary: string): Opinion => ({
    state: "made",
    verdict,
    summary,
    byRule: true,
  })
  if (droppedByRenovate(pull)) return rule("close", CLOSE.dropped)
  if (around.step) return rule("step", around.step)
  if (around.close) return rule("close", around.close)
  const row = around.rows.find(
    (row) => row.headSha === pull.headSha && row.baseRef === pull.base,
  )
  const said: Opinion | null =
    // With tries left over, no new one could be made: it is an old step (./hold).
    row?.verdict && row.verdict !== "person" && !row.pending && row.tries === 0
      ? {
          state: "made",
          verdict: row.verdict,
          summary: row.summary,
          byRule: false,
        }
      : null
  // Getting it green would be work for nothing.
  if (said?.verdict === "close" || said?.verdict === "step") return said
  if (pull.checks === "failed") return rule("fix", OPINION.red(pull.failed))
  if (pull.conflicts) return rule("fix", OPINION.conflicts(pull.base))
  if (around.failedInBatch !== null) {
    return rule("fix", OPINION.failedInBatch(around.failedInBatch))
  }
  if (around.own) return rule("merge", around.own)
  if (said) return said
  const none = { verdict: null, summary: null, byRule: false }
  if (row && !row.pending) return { state: "failed", ...none }
  if (around.model === "off") return null
  return { state: around.model === "paused" ? "paused" : "looking", ...none }
}

/** What the model says is wrong with this commit, where it says "fix first". */
export async function saysToFix(
  db: Db,
  at: { repoId: string; prNumber: number; headSha: string; baseRef: string },
): Promise<string | null> {
  const row = await db.pullOpinion.findUnique({
    where: { repoId_prNumber_headSha_baseRef: at },
  })
  return row?.verdict === "fix" && !row.pending ? (row.summary ?? "") : null
}

/**
 * The model's usage is out. It is one model for the whole install, so nobody
 * is asked until then.
 */
export async function modelPaused(db: Db, now: Date): Promise<boolean> {
  const row = await db.pullOpinion.findFirst({
    where: { limited: true, retryAt: { gt: now } },
    select: { id: true },
  })
  return row !== null || (await outOfBudgetUntil(db)) !== null
}
