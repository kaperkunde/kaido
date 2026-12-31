import type { ForgeFileChange } from "@/lib/core/contracts/forge"

import type { StoredPull } from "./snapshot"

/**
 * A release pull request, like the one Changesets keeps open: it raises
 * versions, writes release notes and removes the change files they were made
 * from. Release tools open it with the workflow's own token, and GitHub holds
 * the checks of such a pull request until somebody starts them. Kaido does, by a
 * commit without changes (`startHeld` in ./run), and merges none without them.
 * Only its whole diff proves what it is, never a title or a branch.
 */

const NOTES = /(^|\/)CHANGELOG\.md$/i
const USED = /^\.changeset\/[^/]+\.md$/
const PACKAGE = /(^|\/)package\.json$/
const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?`
/** Semver alone: a script can have the name "version" too. */
const VERSION = new RegExp(String.raw`^\s*"version": "(${SEMVER})",?\s*$`)
const NAME = /^\s*"name": "([^"]+)",?\s*$/
const DEPENDS = new RegExp(
  String.raw`^\s*"([^"]+)": "(?:workspace:)?(?:\^|~|>=)?(${SEMVER})",?\s*$`,
)

/** The lines of a patch that start with `sign`, without it. */
const linesOf = (patch: string, sign: "+" | "-" | " ") =>
  patch
    .split("\n")
    .filter((line) => line.startsWith(sign))
    .map((line) => line.slice(1))

/** Whether that is all it changes. What cannot be seen is a no. */
export function onlyReleases(files: ForgeFileChange[]): boolean {
  const packages: string[] = []
  for (const { path, patch, from } of files) {
    if (from) return false
    if (NOTES.test(path)) continue
    if (!patch) return false
    if (PACKAGE.test(path)) packages.push(patch)
    else if (!USED.test(path) || linesOf(patch, "+").length > 0) return false
  }
  /** The new version of each package that it releases, by name. */
  const released = new Map<string, string>()
  let raised = 0
  for (const patch of packages) {
    const version = linesOf(patch, "+").flatMap(
      (line) => VERSION.exec(line)?.[1] ?? [],
    )[0]
    if (!version) continue
    raised++
    // It stands right above the version, where a patch shows it.
    const name = linesOf(patch, " ").flatMap(
      (line) => NAME.exec(line)?.[1] ?? [],
    )[0]
    if (name) released.set(name, version)
  }
  if (raised === 0) return false
  return packages.every((patch) => {
    const before = linesOf(patch, "-")
    const after = linesOf(patch, "+")
    return (
      before.length === after.length &&
      after.every((line, index) => {
        const old = before[index]!
        if (VERSION.test(line)) return VERSION.test(old)
        // One package of the repository that uses another one it releases.
        const [, name, version] = DEPENDS.exec(line) ?? []
        return (
          name !== undefined &&
          released.get(name) === version &&
          old.trimStart().startsWith(`"${name}": `)
        )
      })
    )
  })
}

/** A bot's in the repository itself, whose checks did not start. */
export const bareRelease = (
  pull: Pick<StoredPull, "isBot" | "ownBranch" | "checks" | "conflicts"> & {
    releases?: boolean | null
  },
): boolean =>
  pull.isBot &&
  pull.ownBranch &&
  pull.checks === "none" &&
  pull.conflicts === false &&
  pull.releases === true
