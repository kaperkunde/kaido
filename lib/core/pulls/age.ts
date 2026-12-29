import { ok, type Result } from "@kaperkunde/next-kit"

import type {
  ForgeAdapter,
  ForgeFileChange,
  ForgePullRequestState,
  RepoName,
} from "@/lib/core/contracts/forge"
import { AGE_CHECK, isUpdateBot } from "@/lib/core/forge/bots"
import { publishedAt, readPackageName } from "@/lib/core/repos/npm"
import { isPublicNow } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { PullRun, Repo } from "@/lib/generated/prisma/client"

import { byBot } from "./rebase"

/**
 * When an update is old enough for Renovate. It says so only on its own
 * commits, so once somebody else added one, Kaido works the time out itself.
 */

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const UNITS: Record<string, number> = {
  minute: 60_000,
  hour: HOUR,
  day: DAY,
  week: 7 * DAY,
  month: 31 * DAY,
}

const CONFIGS = [
  "renovate.json",
  "renovate.json5",
  ".github/renovate.json",
  ".github/renovate.json5",
  ".renovaterc",
  ".renovaterc.json",
  ".renovaterc.json5",
]
const AGE =
  /["']?(?:minimumReleaseAge|stabilityDays)["']?\s*:\s*(?:"([^"]*)"|'([^']*)'|([\w.]+))/g

/**
 * How old an update has to be: the longest time these settings name, and no
 * less than a day, as what they extend is not read. Null: one is not
 * understood.
 */
export function ageAsked(configs: string[]): number | null {
  let longest = DAY
  for (const [, double, single, bare] of configs.join("\n").matchAll(AGE)) {
    const said = double ?? single ?? bare ?? ""
    if (said === "null") continue
    const [, count, unit = "day"] =
      /^(\d{1,4})(?:\s*(minute|hour|day|week|month)s?)?$/.exec(said.trim()) ??
      []
    if (!count) return null
    longest = Math.max(longest, Number(count) * UNITS[unit]!)
  }
  return longest
}

/** Each of them is a request to the registry. */
const RELEASES_MAX = 20
const LOCK = /(^|\/)pnpm-lock\.yaml$/
const MANIFESTS = /(^|\/)(package\.json|pnpm-workspace\.yaml)$/
const LOCKED = /^\+\s+'?(@?[^@\s'"]+)@(\d[^\s:'"()]*)(?:\([^:]*\))?'?:/

/**
 * The releases an update brings in, by its lock file. Null where that does not
 * name them all.
 */
export function releasesIn(
  changes: ForgeFileChange[],
): { name: string; version: string }[] | null {
  const locks = changes.filter(({ path }) => LOCK.test(path))
  if (
    locks.length === 0 ||
    changes.some(({ path }) => !LOCK.test(path) && !MANIFESTS.test(path))
  ) {
    return null
  }
  const found = new Map<string, { name: string; version: string }>()
  for (const { patch } of locks) {
    if (patch === null) return null
    for (const line of patch.split(/\r?\n/)) {
      const [, given, version] = LOCKED.exec(line) ?? []
      if (!given || !version) continue
      const name = readPackageName(given)
      if (!name) return null
      found.set(`${name}@${version}`, { name, version })
    }
  }
  return found.size > 0 && found.size <= RELEASES_MAX
    ? [...found.values()]
    : null
}

type Linked = { forge: ForgeAdapter; repo: RepoName }

/** Null: that cannot be told, so what else is known counts. */
async function newestRelease(
  db: Db,
  { forge, repo: name }: Linked,
  repo: Repo,
  run: Pick<PullRun, "baseRef" | "startSha">,
): Promise<Date | null> {
  const diff = await forge.compare(name, run.baseRef, run.startSha)
  const releases = diff.ok ? releasesIn(diff.changes ?? []) : null
  // Nothing private is asked for.
  if (!releases || !(await isPublicNow(db, repo))) return null
  let newest: Date | null = null
  for (const release of releases) {
    const at = await publishedAt(release.name, release.version)
    if (!at) return null
    if (!newest || at > newest) newest = at
  }
  return newest
}

/**
 * When the wait that these checks stand for is over: counted from the newest
 * release in the update, else from the bot's last commit, which is younger than
 * every release in it. Null: it cannot be worked out. It fails only where the
 * forge does not answer.
 */
export async function oldEnoughAt(
  db: Db,
  linked: Linked,
  {
    repo,
    run,
    pr,
    waits,
  }: {
    repo: Repo
    run: Pick<PullRun, "baseRef" | "startSha" | "headSha">
    pr: Pick<ForgePullRequestState, "author">
    /** The names of the checks that the bot left open. */
    waits: string[]
  },
): Promise<Result<{ until: Date | null }>> {
  const unknown = ok({ until: null })
  if (!isUpdateBot(pr.author) || waits.some((name) => name !== AGE_CHECK)) {
    return unknown
  }
  const { forge, repo: name } = linked
  const read = await forge.readFiles(name, {
    base: run.baseRef,
    head: run.baseRef,
    paths: CONFIGS,
  })
  const silent = (code: string) =>
    code === "UNAVAILABLE" || code === "RATE_LIMITED"
  if (!read.ok) {
    return silent(read.code) ? { ...read, code: "UNAVAILABLE" } : unknown
  }
  if (read.files.some(({ complete }) => !complete)) return unknown
  const age = ageAsked(read.files.flatMap(({ after }) => after ?? []))
  if (age === null) return unknown
  const listed = await forge.commitsSince(name, run.baseRef, run.headSha)
  if (!listed.ok && silent(listed.code)) {
    return { ...listed, code: "UNAVAILABLE" }
  }
  const pushed = (listed.ok ? listed.commits : [])
    .flatMap((commit) => (byBot(commit, pr.author) ? (commit.at ?? []) : []))
    .sort((a, b) => +b - +a)[0]
  const from = (await newestRelease(db, linked, repo, run)) ?? pushed
  return ok({ until: from ? new Date(+from + age) : null })
}
