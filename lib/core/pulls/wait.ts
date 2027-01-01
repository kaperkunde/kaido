import { createHash } from "node:crypto"

import type { Db } from "@/lib/db"
import type { PullRun } from "@/lib/generated/prisma/client"

import { appRules, ruleFor } from "./rule"
import type { StoredPull } from "./snapshot"
import { isOver } from "./store"
import { ruleSection } from "./task"
import { isUpdate } from "./update"

/**
 * A pull request that the team's rule lets merge once a moment has come, with
 * nothing else in the way. Nobody is asked, and it is not judged again before
 * that. The moment is a session's word, so it merges nothing: it only says when
 * the next one looks.
 */

/** Longer than this is for a person to know of. */
const WAIT_MAX_MS = 31 * 24 * 60 * 60_000
/** Moments that came at one commit, and then it had to wait again. */
const WAITS_MAX = 2

const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?Z$/

/** A moment in UTC as the task asks for it, or null. */
export function readMoment(said: string | undefined): Date | null {
  if (!said || !MOMENT.test(said)) return null
  const at = new Date(said)
  return Number.isNaN(+at) ? null : at
}

/** Known by it: a wait is over once the rule is another one. */
export const ruleKey = (rule: Parameters<typeof ruleSection>[0]): string =>
  createHash("sha256").update(ruleSection(rule)).digest("hex")

/** Of the rule as it is now, where Kaido may merge by it. */
export const ruleKeyNow = async (
  db: Db,
  repoId: string,
  stored: string,
): Promise<string> =>
  ruleKey({
    rule: ruleFor(stored, true),
    appRules: await appRules(db, repoId),
  })

/**
 * Until when a run may leave it to time, or null: then a person is asked. One
 * that came while the session worked is fine, as it is judged again at once.
 */
export async function acceptWait(
  db: Db,
  run: PullRun,
  until: Date,
  now: Date,
): Promise<Date | null> {
  if (until < (run.startedAt ?? now)) return null
  if (+until - +now > WAIT_MAX_MS) return null
  const passed = await db.pullRun.count({
    where: {
      id: { not: run.id },
      repoId: run.repoId,
      prNumber: run.prNumber,
      headSha: run.headSha,
      worked: true,
      waitsUntil: { lte: now },
    },
  })
  return passed < WAITS_MAX ? until : null
}

/**
 * Until when it only waits by the newest run on it, or null. A bot's rebase of
 * the same update changes nothing about that: what it is then is judged when
 * the time has come.
 */
export function waitsByRule(
  last:
    | Pick<
        PullRun,
        "state" | "headSha" | "baseRef" | "title" | "waitsUntil" | "ruleKey"
      >
    | null
    | undefined,
  pull: Pick<
    StoredPull,
    | "headSha"
    | "headByPerson"
    | "base"
    | "title"
    | "isBot"
    | "author"
    | "checks"
    | "conflicts"
  >,
  key: string | undefined,
  now: Date,
): Date | null {
  if (!last?.waitsUntil || !isOver(last.state)) return null
  if (last.waitsUntil <= now || last.ruleKey !== key) return null
  if (pull.checks === "failed" || pull.conflicts === true) return null
  const same =
    last.headSha === pull.headSha ||
    (isUpdate(pull) &&
      !pull.headByPerson &&
      last.title === pull.title.slice(0, 300))
  return same && last.baseRef === pull.base ? last.waitsUntil : null
}
