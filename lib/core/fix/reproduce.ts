import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import type { ReproResult } from "@/lib/generated/prisma/enums"

import { oneLine } from "./claude-sessions"
import { scrub } from "./scrub"

/**
 * Red/green: how a reproducing session says what came of it, and which failing
 * test an earlier run left for a later one.
 */

export const REPRODUCED_MARK = "KAIDO-REPRODUCED"
export const NOT_REPRODUCED_MARK = "KAIDO-NOT-REPRODUCED"
const NOTE_MAX = 1000

export const REPRODUCE_END_RULES = [
  "- Otherwise end with one of these as your last message, with nothing before it and no code block around it.",
  "  When your test fails for the right reason and is pushed:",
  REPRODUCED_MARK,
  "<which test it is, how to run it and how it fails>",
  "  When you cannot reproduce the bug, whatever the reason, push nothing and write:",
  NOT_REPRODUCED_MARK,
  "<what you tried, and what stopped you>",
].join("\n")

export type Reproduction = { result: ReproResult; note: string }

/** What the session's last message says came of it, or null. */
export function readReproduction(
  message: string | undefined,
): Reproduction | null {
  if (!message) return null
  const [first = "", ...rest] = message.trim().split(/\r?\n/)
  const mark = first.trimEnd()
  const result: ReproResult | null =
    mark === REPRODUCED_MARK
      ? "reproduced"
      : mark === NOT_REPRODUCED_MARK
        ? "not_reproduced"
        : null
  if (!result) return null
  const note = oneLine(scrub(rest.join("\n")), NOTE_MAX)
  return note ? { result, note } : null
}

/** The newest run of the issue on a repository that tried to reproduce. */
export function latestTest(
  db: Db,
  issueId: string,
  repoId: string,
  except?: string,
) {
  return db.fixRun.findFirst({
    where: {
      issueId,
      repoId,
      testResult: { not: null },
      ...(except ? { id: { not: except } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
  })
}

/**
 * The run whose failing test `run` may start from, or null. A trusted run
 * takes only one made from reports that are still trusted: a test that public
 * reports led to never reaches what Kaido merges on trust.
 */
export async function keptTest(
  db: Db,
  run: FixRun,
  trustedReportIds: string[] | null,
): Promise<FixRun | null> {
  const found = await latestTest(db, run.issueId, run.repoId, run.id)
  if (
    found?.testResult !== "reproduced" ||
    !found.testBranch ||
    !found.testSha ||
    found.baseBranch !== run.baseBranch
  ) {
    return null
  }
  if (
    run.trustedPerson !== null &&
    !(
      found.trustedPerson !== null &&
      found.trustedReportIds.every((id) => trustedReportIds?.includes(id))
    )
  ) {
    return null
  }
  // A merge since then has the fix the test was waiting for.
  const merged = await db.fixRun.count({
    where: {
      issueId: run.issueId,
      repoId: run.repoId,
      state: "merged",
      // When it was merged: the run itself may be older than the test.
      updatedAt: { gte: found.createdAt },
    },
  })
  return merged > 0 ? null : found
}
