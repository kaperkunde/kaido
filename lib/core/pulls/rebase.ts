import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type {
  CompareErrorCode,
  ForgeAdapter,
  ForgeCommit,
  ForgeFileChange,
  ForgePullRequestState,
  RepoName,
} from "@/lib/core/contracts/forge"
import { isUpdateBot } from "@/lib/core/forge/bots"
import type { PullRun } from "@/lib/generated/prisma/client"
import { PULL_RUN } from "@/lib/strings/pulls"

import { FORGE_ACCOUNT } from "./authors"

/**
 * An update bot rebases its own pull requests, each time another one is
 * merged. A merge that a person asked for outlives that, where it is still the
 * update they saw.
 */

type Linked = { forge: ForgeAdapter; repo: RepoName }

/**
 * `dropped`: commits of the fixer are gone. `kept`: some are still there.
 * `others`: it is the bot's rebase, but what it changes in these protected
 * files is not what the person saw.
 */
export type Rebase =
  | { same: false; others?: string[] }
  | ({ same: true } & {
      dropped: boolean
      kept: boolean
    })

export const sameTitle = (
  pr: Pick<ForgePullRequestState, "title">,
  run: Pick<PullRun, "title">,
) => pr.title.slice(0, 300) === run.title

/** Signed by the bot, or by the forge for it: a name alone proves nothing. */
export const byBot = (commit: ForgeCommit, bot: string) =>
  commit.verified &&
  commit.author === bot &&
  (commit.committer === bot || commit.committer === FORGE_ACCOUNT)

/**
 * What a file's change says, wherever in the file it is now. The lines around
 * it count too. Null: the forge does not show it.
 */
const wordsOf = ({ path, from, patch }: ForgeFileChange) =>
  patch === null
    ? null
    : JSON.stringify([path, from ?? null, patch.replace(/^@@ .*$/gm, "@@")])

/**
 * The protected files whose change is none of those `seen`. Names are not
 * enough here: a person has to have looked at what changes in them.
 */
function notSeen(
  now: { files: string[]; changes?: ForgeFileChange[] },
  seen: { changes?: ForgeFileChange[] }[],
  isProtected: (file: string) => boolean,
): string[] {
  const known = new Set(
    seen.flatMap(({ changes }) => (changes ?? []).map(wordsOf)),
  )
  return now.files.filter(isProtected).filter((file) => {
    const change = now.changes?.find(
      ({ path, from }) => path === file || from === file,
    )
    const words = change ? wordsOf(change) : null
    return words === null || !known.has(words)
  })
}

/**
 * Of the files that `about` names, those whose change is not the same in both.
 * What the forge does not show may be another one.
 */
export function changedOtherwise(
  before: { files: string[]; changes?: ForgeFileChange[] },
  after: { files: string[]; changes?: ForgeFileChange[] },
  about: (file: string) => boolean,
): string[] {
  const said = ({ changes = [] }: typeof before, file: string) => {
    const words = changes
      .filter(({ path, from }) => path === file || from === file)
      .map(wordsOf)
    return words.length === 0 || words.includes(null) ? null : words.join()
  }
  return [...new Set([...before.files, ...after.files])]
    .filter(about)
    .filter((file) => {
      const words = said(before, file)
      return words === null || words !== said(after, file)
    })
}

/**
 * The files that can have been in conflict: both sides changed them, or what
 * one of them was before or after a rename. The forge does not name them.
 */
export function onBothSides(
  ...sides: { files: string[]; changes?: ForgeFileChange[] }[]
): Set<string> {
  const both = new Set(
    sides[0]?.files.filter((file) =>
      sides.every(({ files }) => files.includes(file)),
    ),
  )
  for (const { path, from } of sides.flatMap(({ changes = [] }) => changes)) {
    if (from && (both.has(path) || both.has(from))) both.add(path).add(from)
  }
  return both
}

/**
 * Whether the new head `sha` is the update that was asked for, rebased by the
 * bot that opened it. The caller has checked that it is open and has the same
 * base. What cannot be read, and never will be, is not the same.
 */
export async function readRebase(
  linked: Linked,
  run: Pick<PullRun, "title" | "headRef" | "baseRef" | "startSha" | "headSha">,
  pr: ForgePullRequestState,
  sha: string | null,
  isProtected: (file: string) => boolean,
): Promise<Result<Rebase, CompareErrorCode>> {
  const other = ok({ same: false as const })
  const bot = pr.author
  if (
    !isUpdateBot(bot) ||
    !pr.ownBranch ||
    pr.head !== run.headRef ||
    sha === null ||
    sha === run.headSha ||
    !sameTitle(pr, run)
  ) {
    return other
  }
  const { forge, repo } = linked
  const orOther = <T extends { ok: false; code: CompareErrorCode }>(read: T) =>
    read.code === "UNAVAILABLE" || read.code === "RATE_LIMITED" ? read : other

  const now = await forge.commitsSince(repo, run.baseRef, sha)
  if (!now.ok) return orOther(now)
  if (now.commits.length === 0) return other
  // What Kaido put on it in this run: neither the bot's nor from the base.
  let fixers: string[] = []
  if (run.headSha !== run.startSha) {
    const [since, beyond] = await Promise.all([
      forge.commitsSince(repo, run.startSha, run.headSha),
      forge.commitsSince(repo, run.baseRef, run.headSha),
    ])
    if (!since.ok) return orOther(since)
    if (!beyond.ok) return orOther(beyond)
    const own = new Set(beyond.commits.map((commit) => commit.sha))
    fixers = since.commits
      .filter((commit) => own.has(commit.sha) && !byBot(commit, bot))
      .map((commit) => commit.sha)
  }
  if (
    !now.commits.every(
      (commit) => byBot(commit, bot) || fixers.includes(commit.sha),
    )
  ) {
    return other
  }
  const there = new Set(now.commits.map((commit) => commit.sha))
  const kept = fixers.some((commit) => there.has(commit))
  const dropped = fixers.some((commit) => !there.has(commit))

  const [after, ...before] = await Promise.all(
    [sha, run.startSha, ...(kept ? [run.headSha] : [])].map((head) =>
      forge.compare(repo, run.baseRef, head),
    ),
  )
  if (!after!.ok) return orOther(after!)
  const seen = new Set<string>()
  const diffs: Parameters<typeof notSeen>[1] = []
  for (const diff of before) {
    if (!diff.ok) return orOther(diff)
    diffs.push(diff)
    for (const file of diff.files) seen.add(file)
  }
  if (after!.files.some((file) => !seen.has(file))) return other

  // Anybody can set the branch back to an older commit of the bot's.
  const last = await forge.readLastPush(repo, run.headRef)
  if (!last.ok) return orOther(last)
  if (last.push?.sha !== sha) return fail("UNAVAILABLE", PULL_RUN.pusherUnknown)
  if (last.push.by !== bot) return other
  const others = notSeen(after!, diffs, isProtected)
  return others.length === 0
    ? ok({ same: true, dropped, kept })
    : ok({ same: false, others })
}
