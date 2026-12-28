import { storedPulls } from "@/lib/core/pulls/snapshot"
import { quoteUntrusted } from "@/lib/core/security/quote"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { WAIT } from "@/lib/strings/fix"

import { oneLine } from "./claude-sessions"
import { scrub } from "./scrub"
import { ACTIVE_STATES } from "./states"
import { waitableFor } from "./wait"

/**
 * "Other work in this repository", for a session's task. Sessions start one by
 * one, so of any two the later sees the earlier. Titles, summaries and branch
 * names hold public words: they are only quoted.
 */

export const OTHERS_MAX = 3000
/** What the list of pull requests takes besides its lines. */
const HEADING = 150

export type OtherWork = {
  text: string
  /** The Kaido issues it may wait for. */
  waitFor: number[]
}

const INTRO = [
  "Other work in this repository",
  "Kaido listed this so that you know what else is under way. It asks nothing of you.",
].join("\n")

/** Where the other run is, in Kaido's words. */
function whereabouts(run: FixRun): string {
  if (run.state === "paused") return "waits for a person"
  if (run.state === "waiting_outside") {
    return "waits for something outside the code"
  }
  if (run.waitingForIssueId) return "waits for another issue to be solved"
  if (run.waitingForPull) {
    return `waits for pull request ${run.waitingForPull} to be merged`
  }
  if (run.waitingForTools) return "waits for a person's answer"
  if (run.waitingForId) {
    return run.state === "queued" ? "waits for another fix" : "is ready"
  }
  return run.prNumber
    ? `has pull request ${run.prNumber}, not merged yet`
    : "is being fixed now"
}

/** Null: there is none. */
export async function otherWork(
  db: Db,
  run: FixRun,
): Promise<OtherWork | null> {
  const trusted = run.trustedPerson !== null
  const [runs, snapshot] = await Promise.all([
    db.fixRun.findMany({
      where: {
        repoId: run.repoId,
        id: { not: run.id },
        issueId: { not: run.issueId },
        reproduceOnly: false,
        OR: [
          {
            state: { in: ACTIVE_STATES.filter((state) => state !== "queued") },
          },
          // Its session has begun.
          { state: "queued", sessionId: { not: null } },
          { state: "paused" },
        ],
      },
      orderBy: { number: "desc" },
      take: 30,
      include: {
        issue: {
          select: {
            number: true,
            title: true,
            publicSummary: true,
            confidential: true,
          },
        },
      },
    }),
    // A trusted run reads nothing the public wrote.
    trusted
      ? null
      : db.pullRequestSnapshot.findUnique({ where: { repoId: run.repoId } }),
  ])
  const waitable = await waitableFor(db, run, runs)

  const blocks: string[] = []
  const waitFor: number[] = []
  let room = OTHERS_MAX - INTRO.length
  const add = (block: string) => {
    if (block.length + 1 > room) return false
    blocks.push(block)
    room -= block.length + 1
    return true
  }
  // What it may have to wait for first.
  for (const other of [
    ...waitable,
    ...runs.filter((row) => !waitable.includes(row)),
  ]) {
    const { issue } = other
    // What this session writes may be public.
    const wordless = trusted || issue.confidential
    const said = [
      !wordless && issue.title
        ? `Title: ${oneLine(scrub(issue.title), 200)}`
        : "",
      other.branch ? `Branch: ${other.branch}` : "",
      !wordless && issue.publicSummary
        ? `Summary: ${oneLine(scrub(issue.publicSummary), 300)}`
        : "",
    ].filter(Boolean)
    const added = add(
      [
        `Kaido issue ${issue.number} ${whereabouts(other)}.`,
        ...(said.length > 0
          ? [
              quoteUntrusted(said.join("\n"), {
                label: `issue ${issue.number}`,
              }),
            ]
          : []),
      ].join("\n"),
    )
    if (added && waitable.includes(other)) waitFor.push(issue.number)
  }

  const listed = new Set(runs.map((row) => row.prNumber))
  const lines: string[] = []
  let used = HEADING
  for (const pull of storedPulls(snapshot?.items)) {
    if (listed.has(pull.number)) continue
    const line = `${pull.number}: ${oneLine(scrub(pull.title), 150)} (branch ${pull.head})`
    if (used + line.length + 1 > room) break
    lines.push(line)
    used += line.length + 1
  }
  if (lines.length > 0) {
    add(
      `Other open pull requests:\n${quoteUntrusted(lines.join("\n"), { label: "pull requests" })}`,
    )
  }
  if (blocks.length === 0) return null
  return { text: [INTRO, ...blocks].join("\n"), waitFor }
}

/** What a session is told of the pull request it builds on. */
export const buildWords = (issue: number, sha: string, branch: string) =>
  `${WAIT.build(issue, sha)}\n${quoteUntrusted(branch, { label: "its branch" })}`
