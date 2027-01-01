import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"
import { plain } from "@/lib/core/fix/abandon"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import { NEEDS_HUMAN_LABEL } from "@/lib/core/fix/machine"
import { NOTE_MARK, readNote } from "@/lib/core/fix/note"
import type { Db } from "@/lib/db"
import type { PullRun, PullVerdict } from "@/lib/generated/prisma/client"
import { JUDGE } from "@/lib/strings/pulls"

import { bareRelease } from "./release"
import { isOver } from "./store"
import { readMoment } from "./wait"

/**
 * The fixer judges an open pull request by the team's rule. A session has read
 * public text, so only its verdict, one of a closed list, has any effect, and
 * code decides first and last what is a person's whatever the verdict says.
 */

const FIRST_LINE =
  /^KAIDO-VERDICT: (?:(merge|fix|close|person)|wait(?:[ \t]+(\S+))?)[ \t]*$/

export type Said = {
  verdict: PullVerdict
  reason: string
  note: string | null
  /** With `person`: only until then, as nothing but time is in the way. */
  until: Date | null
}

/** What the session's last message decides, or null. */
export function readVerdict(message: string | undefined): Said | null {
  const [first = "", ...rest] = (message ?? "")
    .trim()
    .split(/\r\n?|\n|\u2028|\u2029/)
  const found = FIRST_LINE.exec(first)
  if (!found) return null
  // A wait without a moment that can be read is for a person.
  const verdict = (found[1] ?? "person") as PullVerdict
  const until = readMoment(found[2])
  const at = rest.findIndex((line) => line.trimEnd() === NOTE_MARK)
  const reason = oneLine(plain(at === -1 ? rest : rest.slice(0, at)))
  // Without a why nobody could tell whether it was right.
  if (!reason) return null
  const note = at === -1 ? null : readNote(rest.slice(at).join("\n"))
  return { verdict, reason, note, until }
}

/** Why it is a person's by what the forge says of it, or null. */
export function staysWith(
  pull: Pick<ForgeOpenPullRequest, "ownBranch" | "labels" | "review">,
): string | null {
  if (!pull.ownBranch) return JUDGE.fork
  if (pull.labels.includes(NEEDS_HUMAN_LABEL)) return JUDGE.labelled
  return pull.review ? JUDGE.review[pull.review] : null
}

/** The same, before a session is spent on it. */
export function leftFor(
  pull: Parameters<typeof staysWith>[0] &
    Parameters<typeof bareRelease>[0] &
    Pick<ForgeOpenPullRequest, "rules">,
): string | null {
  const stays = staysWith(pull)
  if (stays) return stays
  // With conflicts none run, and the fixer can solve those. Those of a release
  // Kaido starts.
  if (pull.checks === "none" && !pull.conflicts && !bareRelease(pull)) {
    return JUDGE.noChecks
  }
  // While checks run, those are what blocks it.
  return pull.checks === "passed" && pull.rules === "blocked"
    ? JUDGE.blocked
    : null
}

/** The fix run a pull request came from: its own strategy says who merges. */
export function ownFixRun(
  db: Db,
  repoId: string,
  pull: { number: number; head: string },
) {
  return db.fixRun.findFirst({
    where: {
      repoId,
      OR: [
        { prNumber: pull.number },
        { branch: pull.head },
        { testBranch: pull.head },
      ],
    },
    select: { number: true },
  })
}

/**
 * Whether this head was judged already, or a person took its merge back. One
 * that needs work is taken up again after a fix that did not hold. One that
 * only had to wait (./wait) is not settled by that.
 */
export async function isJudged(
  db: Db,
  repoId: string,
  pull: { number: number; headSha: string },
  red: boolean,
): Promise<boolean> {
  const runs = await db.pullRun.findMany({
    where: { repoId, prNumber: pull.number, headSha: pull.headSha },
    select: {
      headSha: true,
      verdict: true,
      trigger: true,
      state: true,
      waitsUntil: true,
    },
  })
  return judgedAt(runs, pull.headSha, red)
}

/** The same, from all runs on it. */
export const judgedAt = (
  runs: Pick<
    PullRun,
    "headSha" | "verdict" | "trigger" | "state" | "waitsUntil"
  >[],
  head: string,
  red: boolean,
): boolean =>
  runs.some(
    ({ headSha, verdict, trigger, state, waitsUntil }) =>
      headSha === head &&
      waitsUntil === null &&
      ((red ? verdict === "person" || verdict === "close" : verdict !== null) ||
        (trigger === "merge" && state === "cancelled")),
  )

/** What a card says of it. One that was not carried out is a person's now. */
export function judgedAs(
  run: Pick<PullRun, "state" | "verdict" | "reason" | "outcome" | "waitsUntil">,
): { verdict: PullVerdict | "wait"; reason: string } | null {
  if (!run.verdict) return null
  if (run.waitsUntil) return { verdict: "wait", reason: run.reason ?? "" }
  const done = run.state === "merged" || run.state === "closed"
  if (run.verdict !== "person" && isOver(run.state) && !done) {
    return { verdict: "person", reason: run.outcome ?? run.reason ?? "" }
  }
  return { verdict: run.verdict, reason: run.reason ?? run.outcome ?? "" }
}
