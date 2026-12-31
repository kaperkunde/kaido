import { ok, type Result } from "@kaperkunde/next-kit"

import { LIVE } from "@/lib/core/apps/live"
import { hiddenFrom } from "@/lib/core/issues/private-words"
import {
  readOnly,
  readsForSession,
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
 * A fix that makes the matching change in another repository itself: in those
 * its app uses too, and where an admin allows it in the ones in
 * `Repo.companions` (`Repo.companionsInSession`, off at first). It pushes one
 * more branch there and opens one pull request, which Kaido treats as any that
 * somebody opened in that repository. Everywhere else the change is asked for (`companion.ts`).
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
 * Those that a session may change beside its own: the other repositories of its
 * app, and of the companions what triage or a person marked for a change. Only
 * where a change by a session of its own would start without a person too (`approvedAhead`, `findingNeedsPerson`).
 */
export async function pairedFor(
  db: Db,
  run: Pick<FixRun, "orgId" | "issueId" | "step" | "trustedPerson">,
  repo: Asker,
  issue: { number: number; appId: string; confidential: boolean },
  { reads, fixedPrivate }: Pick<SessionReads, "reads" | "fixedPrivate">,
): Promise<{ paired: Paired[]; mayBePublic: Repo[] }> {
  const none = { paired: [], mayBePublic: [] }
  // A pull request that Kaido does not know of could tell of a confidential one.
  if (reads.length === 0 || run.step !== "fix" || issue.confidential) {
    return none
  }
  if (run.trustedPerson === null && !(await fromTrusted(db, run.issueId))) {
    return none
  }
  const paired: Paired[] = []
  const mayBePublic: Repo[] = []
  for (const read of reads) {
    // What is private here could be carried into the open there.
    if (read.private !== true && !allPublic(reads, fixedPrivate)) continue
    const target = await changeableRepo(db, run.orgId, read.repo)
    // There nobody wants a pull request.
    if (!target || target.strategy === "branch_only") continue
    const own = target.apps.some(({ appId }) => appId === issue.appId)
    if (!own && !(read.changes && isPaired(repo, read.repo))) continue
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

/**
 * What a fix session starts with, and which of it that session may change.
 * Those are attached to it: it cannot push to one it cloned itself.
 */
export async function readsForFix(
  db: Db,
  run: FixRun,
  repo: Repo,
): Promise<
  Result<SessionReads & { pairs: Awaited<ReturnType<typeof pairedFor>> }>
> {
  const extra = await readsForSession(db, run, repo)
  if (!extra.ok) return extra
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { number: true, appId: true, confidential: true },
  })
  const pairs = await pairedFor(db, run, repo, issue, extra)
  return ok({ ...extra, reads: changeableIn(extra.reads, pairs.paired), pairs })
}

/** Of these reads only the paired ones are the session's to change. */
export const changeableIn = <T extends ReadRepo>(
  reads: T[],
  paired: Paired[],
): T[] =>
  reads.map((read) =>
    paired.some(({ repo }) => sameRepo(repo, read.repo))
      ? { ...read, changeable: true }
      : readOnly(read),
  )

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
export function pairedRules(paired: Paired[], short: boolean): string[] {
  if (paired.length === 0) return []
  return [
    ...paired.map(
      ({ repo, branch, baseBranch, into, protectedPaths }) =>
        `- The team lets you change \`${repo}\` too, in this session. Start there from the branch \`${baseBranch}\`, push one branch, \`${branch}\`, and open one pull request from it into \`${into}\`. Never change files there matching: ${protectedPaths.map((glob) => `\`${glob}\``).join(", ")}.`,
    ),
    [
      "  Do that only where this fix is of no use, or incomplete, without a matching change there, and then finish both: this goes ahead of what these rules say about other repositories.",
      "  If that branch or an open pull request from it is there already, go on with it. Push to no other branch there and merge nothing. Follow that repository's own CLAUDE.md and AGENTS.md, and run its checks.",
      "  Either can be merged first: make each work without the other, and name the pull request in your note.",
      `  If it is not cloned here, or you may not push there, ${short ? "say in your note what is missing there" : `ask for the change with \`${CHANGE_MARK}\`, as said below`}.`,
    ].join("\n"),
  ]
}
