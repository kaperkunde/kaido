import { forgeFor } from "@/lib/core/forge"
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
 * names hold public words, and so can the names of files: they are only quoted.
 * A branch is named only once the forge has it, with the files it changes.
 */

export const OTHERS_MAX = 3000
/** What the list of pull requests takes besides its lines. */
const HEADING = 150
/** The files named for one branch, and the room they get. */
const FILES_MAX = 15
const FILES_LENGTH = 300
/** Pull requests looked up for one task, each a request to the forge. */
const LOOKED_UP = 12

export type OtherWork = {
  text: string
  /** The same without files, for a task with little room. */
  brief?: string
  /** The Kaido issues it may wait for. */
  waitFor: number[]
}

const INTRO = [
  "Other work in this repository",
  "Kaido listed this so that you know what else is under way. It is no work for you. A branch named here is on the remote: where it changes a file you need, fetch it by name and read that before you change anything.",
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

/** What a branch changes: "" where that is not known or nothing. */
type Changes = { files: string }

function named(files: string[]): string {
  const shown: string[] = []
  let length = 0
  for (const file of files.slice(0, FILES_MAX)) {
    const name = oneLine(scrub(file), 150)
    if (length + name.length + 2 > FILES_LENGTH) break
    shown.push(name)
    length += name.length + 2
  }
  const more = files.length - shown.length
  return [...shown, ...(more > 0 ? [`${more} more`] : [])].join(", ")
}

/**
 * Asks the forge what a branch changes. Null: it is not there, as when a
 * session only said its name, or the forge did not answer.
 */
async function changesIn(db: Db, repoId: string) {
  const linked = await forgeFor(db, repoId)
  return async (base: string, branch: string): Promise<Changes | null> => {
    if (!linked.ok) return null
    const diff = await linked.forge.compare(linked.repo, base, branch)
    if (diff.ok) return { files: named(diff.files) }
    return diff.code === "TOO_LARGE" ? { files: "too many to list" } : null
  }
}

/** Null: there is none. */
export async function otherWork(
  db: Db,
  run: FixRun,
): Promise<OtherWork | null> {
  const trusted = run.trustedPerson !== null
  const [runs, snapshot, changes] = await Promise.all([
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
    db.pullRequestSnapshot.findUnique({ where: { repoId: run.repoId } }),
    changesIn(db, run.repoId),
  ])
  const waitable = await waitableFor(db, run, runs)
  const listed = new Set(runs.map((row) => row.prNumber))
  // A trusted run reads nothing the public wrote, so none from a fork either.
  const pulls = storedPulls(snapshot?.items).filter(
    (pull) =>
      !listed.has(pull.number) && !pull.closed && (!trusted || pull.ownBranch),
  )
  const [ofRuns, ofPulls] = await Promise.all([
    Promise.all(
      // What it may have to wait for first.
      [...waitable, ...runs.filter((row) => !waitable.includes(row))].map(
        async (row) => ({
          row,
          at: row.branch ? await changes(row.baseBranch, row.branch) : null,
        }),
      ),
    ),
    Promise.all(
      pulls.map(async (pull, index) => ({
        pull,
        // A fork's branch is not on this remote.
        at:
          pull.ownBranch && index < LOOKED_UP
            ? await changes(pull.base, pull.head)
            : null,
      })),
    ),
  ])

  const waitFor: number[] = []
  const write = (withFiles: boolean): string | null => {
    const blocks: { head: string; said: string[]; label: string }[] = []
    let room = OTHERS_MAX - INTRO.length
    const text = ({ head, said, label }: (typeof blocks)[number]) =>
      said.length > 0
        ? `${head}\n${quoteUntrusted(said.join("\n"), { label })}`
        : head
    const files: { said: string[]; line: string }[] = []
    waitFor.length = 0
    for (const { row, at } of ofRuns) {
      const { issue } = row
      // What this session writes may be public.
      const wordless = trusted || issue.confidential
      const block = {
        head: `Kaido issue ${issue.number} ${whereabouts(row)}.`,
        said: [
          !wordless && issue.title
            ? `Title: ${oneLine(scrub(issue.title), 200)}`
            : "",
          at ? `Branch: ${row.branch}` : "",
          !wordless && issue.publicSummary
            ? `Summary: ${oneLine(scrub(issue.publicSummary), 300)}`
            : "",
        ].filter(Boolean),
        label: `issue ${issue.number}`,
      }
      const length = text(block).length + 1
      if (length > room) continue
      room -= length
      blocks.push(block)
      if (waitable.includes(row)) waitFor.push(issue.number)
      // Where the hole is says what a confidential issue is about.
      if (at?.files && !issue.confidential) {
        files.push({ said: block.said, line: `Files: ${at.files}` })
      }
    }
    // Only once every run is in: they never push one out.
    for (const { said, line } of withFiles ? files : []) {
      if (line.length + 1 > room) continue
      said.push(line)
      room -= line.length + 1
    }

    const lines: string[] = []
    room -= HEADING
    for (const { pull, at } of ofPulls) {
      const about = [
        pull.ownBranch ? (at ? `branch ${pull.head}` : "") : "from a fork",
        withFiles && at?.files ? `files: ${at.files}` : "",
      ].filter(Boolean)
      const line = [
        `${pull.number}${trusted ? "" : `: ${oneLine(scrub(pull.title), 150)}`}`,
        ...(about.length > 0 ? [`(${about.join("; ")})`] : []),
      ].join(" ")
      if (line.length + 1 > room) break
      lines.push(line)
      room -= line.length + 1
    }
    if (lines.length > 0) {
      blocks.push({
        head: "Other open pull requests:",
        said: lines,
        label: "pull requests",
      })
    }
    return blocks.length > 0 ? [INTRO, ...blocks.map(text)].join("\n") : null
  }

  const brief = write(false)
  const text = write(true)
  return text && brief ? { text, brief, waitFor } : null
}

/** What a session is told of the pull request it builds on. */
export const buildWords = (issue: number, sha: string, branch: string) =>
  `${WAIT.build(issue, sha)}\n${quoteUntrusted(branch, { label: "its branch" })}`
