import { LIVE } from "@/lib/core/apps/live"
import { hiddenFrom } from "@/lib/core/issues/private-words"
import {
  sameRepo,
  type ReadRepo,
  type SessionReads,
} from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { FixRun, Repo } from "@/lib/generated/prisma/client"
import { PROTECTED_WORKFLOWS } from "@/lib/strings/trust"

import { CHANGE_MARK, changeableRepo } from "./companion"
import { fromTrusted } from "./origin"

/**
 * A fix that makes the matching change in another repository itself, where an
 * admin allows that for the ones in `Repo.companions`
 * (`Repo.companionsInSession`, off at first). It pushes one more branch there
 * and opens one pull request, which Kaido treats as any that somebody opened in
 * that repository. Everywhere else the change is asked for (`companion.ts`).
 */

export type Paired = {
  repo: string
  /** The one more branch it may push there. The same for each try. */
  branch: string
  baseBranch: string
  /** Where its pull request goes. */
  into: string
  protectedPaths: string[]
  /** That repository's own, from its fix setup. */
  instructions: string
}

type Asker = Pick<Repo, "companions" | "companionsInSession">

/** Whether an admin lets a fix in `asker` change this one in its own session. */
export const isPaired = (asker: Asker, name: string): boolean =>
  asker.companionsInSession &&
  asker.companions.some((companion) => sameRepo(companion, name))

/**
 * Those that a session may change beside its own: what triage or a person
 * marked for a change, and only where a change by a session of its own would
 * start without a person too (`approvedAhead`, `findingNeedsPerson`).
 */
export async function pairedFor(
  db: Db,
  run: Pick<FixRun, "orgId" | "issueId" | "step" | "trustedPerson">,
  repo: Asker,
  issue: { number: number; appId: string; confidential: boolean },
  { reads, fixedPrivate }: Pick<SessionReads, "reads" | "fixedPrivate">,
): Promise<{ paired: Paired[]; mayBePublic: Repo[] }> {
  const none = { paired: [], mayBePublic: [] }
  const marked = reads.filter(
    (read) => read.changes && isPaired(repo, read.repo),
  )
  // A pull request that Kaido does not know of could tell of a confidential one.
  if (marked.length === 0 || run.step !== "fix" || issue.confidential) {
    return none
  }
  if (run.trustedPerson === null && !(await fromTrusted(db, run.issueId))) {
    return none
  }
  const paired: Paired[] = []
  const mayBePublic: Repo[] = []
  for (const read of marked) {
    // What is private here could be carried into the open there.
    if (read.private !== true && !allPublic(reads, fixedPrivate)) continue
    const target = await changeableRepo(db, run.orgId, read.repo)
    // There nobody wants a pull request.
    if (!target || target.strategy === "branch_only") continue
    const asks = await db.app.count({
      where: {
        ...LIVE,
        id: { not: issue.appId },
        alwaysReviewFixes: true,
        repos: { some: { repoId: target.id } },
      },
    })
    if (asks > 0) continue
    paired.push({
      repo: target.fullName,
      branch: `claude/extra-kaido-${issue.number}`,
      baseBranch: target.baseBranch,
      into:
        (target.strategy === "merge_dev" && target.targetBranch) ||
        target.baseBranch,
      protectedPaths: [
        ...new Set([PROTECTED_WORKFLOWS, ...target.protectedPaths]),
      ],
      instructions: target.fixerInstructions,
    })
    if (read.private !== true) mayBePublic.push(target)
  }
  return { paired, mayBePublic }
}

const allPublic = (reads: ReadRepo[], fixedPrivate: boolean | null) =>
  fixedPrivate === false && reads.every((read) => read.private === false)

/** Whether one of them may show others what these reports said in private. */
export async function hiddenFromAny(
  db: Db,
  reportIds: string[],
  repos: Repo[],
): Promise<boolean> {
  for (const repo of repos) {
    if (await hiddenFrom(db, reportIds, repo)) return true
  }
  return false
}

/** What the task says of them. `short`: how to ask for a change is left out. */
export const pairedRules = (paired: Paired[], short: boolean): string[] =>
  paired.map(({ repo, branch, baseBranch, into, protectedPaths }) =>
    [
      `- The team lets you change \`${repo}\` too, in this session. Do that only where this fix is of no use, or incomplete, without a matching change there, and then finish both: this goes ahead of what these rules say about other repositories.`,
      `  Start there from the branch \`${baseBranch}\`, push one branch, \`${branch}\`, and open one pull request from it into \`${into}\`. If an earlier session left that branch or an open pull request from it, go on with those. Push to no other branch there and merge nothing.`,
      `  Follow that repository's own CLAUDE.md and AGENTS.md, as they are on \`${baseBranch}\`, and run its checks as you do here. Never change files there matching: ${protectedPaths.map((glob) => `\`${glob}\``).join(", ")}.`,
      `  Kaido does not merge the two together, and either can be first: make each work without the other. Name that pull request in your note.`,
      `  If that cannot be, if the repository is not cloned here, or if you may not push there, change nothing there and ${short ? "say in your note what is missing there" : `ask for the change with \`${CHANGE_MARK}\`, as said below`}.`,
    ].join("\n"),
  )
