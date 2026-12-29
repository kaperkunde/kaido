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

import { withPresets } from "./presets"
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
  "renovate.jsonc",
  "renovate.json5",
  ".github/renovate.json",
  ".github/renovate.jsonc",
  ".github/renovate.json5",
  ".renovaterc",
  ".renovaterc.json",
  ".renovaterc.jsonc",
  ".renovaterc.json5",
]
const AGE =
  /["']?(?:minimumReleaseAge|stabilityDays)["']?\s*:\s*(?:"([^"]*)"|'([^']*)'|([\w.]+))/g

/**
 * How old an update has to be: the longest time these settings name, and no
 * less than a day. Null: one is not understood.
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
/** One from an address, a file or a repository: no registry dates it. */
const ELSEWHERE = /^\+\s+'?@?[^@\s'"]+@[a-z][a-z+]*:/
/** Files that bring in no release. Any other one might. */
const CODE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|s?css|less|html?|mdx?|snap|sql|svg)$|(^|\/)tsconfig[\w.-]*\.json$/i

type Release = { name: string; version: string }

/** All that these lock files get, by name and version. Null: not all is shown. */
function lockedIn(changes: ForgeFileChange[]): Map<string, Release> | null {
  const found = new Map<string, Release>()
  for (const { path, patch } of changes) {
    if (!LOCK.test(path)) continue
    if (patch === null) return null
    for (const line of patch.split(/\r?\n/)) {
      if (ELSEWHERE.test(line)) return null
      const [, given, version] = LOCKED.exec(line) ?? []
      if (!given || !version) continue
      const name = readPackageName(given)
      if (!name) return null
      found.set(`${name}@${version}`, { name, version })
    }
  }
  return found
}

/**
 * The releases an update brings in, by its lock file. Null where that does not
 * name them all.
 */
export function releasesIn(changes: ForgeFileChange[]): Release[] | null {
  if (changes.some(({ path }) => !LOCK.test(path) && !MANIFESTS.test(path))) {
    return null
  }
  const found = lockedIn(changes)
  return found && found.size > 0 && found.size <= RELEASES_MAX
    ? [...found.values()]
    : null
}

type Diff = { files: string[]; changes?: ForgeFileChange[] }

/**
 * The releases that others added to a bot's update. `touched`: what they
 * changed, also by bringing the base branch in. Null: that cannot be told.
 */
export function releasesAdded(
  touched: Pick<Diff, "files">,
  bots: Diff,
  final: Diff,
): Release[] | null {
  const files = touched.files.filter(
    (file) => final.files.includes(file) && !CODE.test(file),
  )
  if (files.length === 0) return []
  const changes = final.changes ?? []
  if (
    files.some((file) => !LOCK.test(file) && !MANIFESTS.test(file)) ||
    // A manifest alone can name a release too.
    !files.some((file) => LOCK.test(file)) ||
    files.some((file) => !changes.some(({ path }) => path === file))
  ) {
    return null
  }
  const now = lockedIn(changes)
  if (!now) return null
  const before = lockedIn(bots.changes ?? []) ?? new Map<string, Release>()
  const added = [...now].flatMap(([key, one]) => (before.has(key) ? [] : one))
  return added.length <= RELEASES_MAX ? added : null
}

type Linked = { forge: ForgeAdapter; repo: RepoName }

/** When the newest of these came out. Null: that cannot be told. */
async function newestOf(
  db: Db,
  repo: Repo,
  releases: Release[] | null,
): Promise<Date | null> {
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

const silent = (code: string) =>
  code === "UNAVAILABLE" || code === "RATE_LIMITED"

/**
 * When the newest release in the final change came out, or a time by which all
 * of them were out: the bot's last commit for its own, and `changedAt` for what
 * somebody added. Null: the two cannot be told apart.
 */
async function countsFrom(
  db: Db,
  { forge, repo: name }: Linked,
  repo: Repo,
  run: Pick<PullRun, "baseRef" | "headSha">,
  bot: string,
  changedAt: Date,
): Promise<Result<{ from: Date | null }>> {
  const listed = await forge.commitsSince(name, run.baseRef, run.headSha)
  if (!listed.ok) {
    return silent(listed.code)
      ? { ...listed, code: "UNAVAILABLE" }
      : ok({ from: null })
  }
  // Oldest first.
  const { commits } = listed
  const own = commits.findIndex((commit) => !byBot(commit, bot))
  const bots = own < 0 ? commits : commits.slice(0, own)
  const last = bots.at(-1)
  // There is none of the bot's, or not apart from the others.
  if (!last || commits.slice(bots.length).some((one) => byBot(one, bot))) {
    return ok({ from: null })
  }
  const pushed = bots.flatMap(({ at }) => at ?? []).sort((a, b) => +b - +a)[0]
  const diff = await forge.compare(name, run.baseRef, last.sha)
  const from =
    (await newestOf(
      db,
      repo,
      diff.ok ? releasesIn(diff.changes ?? []) : null,
    )) ??
    pushed ??
    null
  if (own < 0 || from === null) return ok({ from })

  const [touched, final] = await Promise.all([
    forge.compare(name, last.sha, run.headSha),
    forge.compare(name, run.baseRef, run.headSha),
  ])
  for (const read of [touched, final]) {
    if (!read.ok && silent(read.code)) return { ...read, code: "UNAVAILABLE" }
  }
  const added =
    touched.ok && final.ok
      ? releasesAdded(touched, diff.ok ? diff : { files: [] }, final)
      : null
  if (added?.length === 0) return ok({ from })
  const at = (await newestOf(db, repo, added)) ?? changedAt
  return ok({ from: at > from ? at : from })
}

/**
 * When the wait that these checks stand for is over, counted from the newest
 * release in the final change. Null: it cannot be worked out. It fails only
 * where the forge does not answer.
 */
export async function oldEnoughAt(
  db: Db,
  linked: Linked,
  {
    repo,
    run,
    pr,
    waits,
    changedAt,
  }: {
    repo: Repo
    run: Pick<PullRun, "baseRef" | "headSha">
    pr: Pick<ForgePullRequestState, "author">
    /** The names of the checks that the bot left open. */
    waits: string[]
    /** By when all that others added was there. */
    changedAt: Date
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
  if (!read.ok) {
    return silent(read.code) ? { ...read, code: "UNAVAILABLE" } : unknown
  }
  if (read.files.some(({ complete }) => !complete)) return unknown
  const whole = await withPresets(
    forge,
    name,
    read.files.flatMap(({ after }) => after ?? []),
  )
  if (!whole.ok) return { ...whole, code: "UNAVAILABLE" }
  const age = whole.configs && ageAsked(whole.configs)
  if (age === null) return unknown
  const counts = await countsFrom(db, linked, repo, run, pr.author, changedAt)
  if (!counts.ok) return counts
  const { from } = counts
  return ok({ until: from && new Date(+from + age) })
}
