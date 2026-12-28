import { PROTECTED_WORKFLOWS } from "@/lib/strings/trust"

import { oneLine } from "./claude-sessions"

/**
 * Protected files are not merged by Kaido alone. Where a person wanted the work,
 * a session may still change one kind: what runs the checks. The routine ones of
 * those can merge without a person (`workflow-judge.ts`).
 */

/** Files with secrets, or globs for them: off limits whoever asks. */
export const isEnv = (path: string) => /\.env(?!ironment)/i.test(path)

/** A workflow, or a glob for some. */
export const isWorkflow = (path: string) =>
  /(^|\/)\.github(\/|$)/.test(path) && !isEnv(path)

const MARK = "Protected:"
const WHY_MAX = 300

/** For a session on work that a person wanted. */
export const WORKFLOW_RULE = `- A person wanted this: if it needs a change to files matching \`${PROTECTED_WORKFLOWS}\`, make it yourself: do not ask. A person merges it. Change only what is needed. Never skip or weaken a check, widen permissions, or use a secret in a new place. Then start your note with a line \`${MARK} <which files and why, in one sentence>\`.`

export const PUSHED_WORKFLOW_RULE =
  "- A pushed workflow can run with the repository's secrets before anybody looks: least permissions, no trigger that gives a fork's code secrets."

/** Why the session changed them, from its note. Untrusted. */
export function readProtectedWhy(note: string | null): string | null {
  const line = note?.split("\n").find((row) => row.startsWith(MARK))
  return (line && oneLine(line.slice(MARK.length), WHY_MAX)) || null
}
