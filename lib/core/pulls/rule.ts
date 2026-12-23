/** The team's rule for what the fixer does with open pull requests. */

export const DEFAULT_PULL_RULE =
  "Work on open pull requests with failing checks or conflicts. Find the cause and get them green. Leave drafts alone."

/** As long as a repository's instructions for the fixer. */
export const PULL_RULE_MAX = 4000

/** What holds: the stored words, or the default where there are none. */
export const effectiveRule = (stored: string) =>
  stored.trim() || DEFAULT_PULL_RULE

/** What is stored: nothing for the default, so a new default reaches it. */
export function storedRule(written: string): string {
  const rule = written.replace(/\r\n/g, "\n").trim()
  return rule === DEFAULT_PULL_RULE ? "" : rule
}
