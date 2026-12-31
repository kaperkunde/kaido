import { shortRepo } from "@/lib/core/issues/labels"
import { pullLeadsTo } from "@/lib/core/fix/findings"
import { forgeFor } from "@/lib/core/forge"
import { sameRepo } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { Repo } from "@/lib/generated/prisma/client"

/** The pull requests that a text names, so that an issue can wait for one. */

const REPO = String.raw`[\w.-]{1,100}(?:\/[\w.-]{1,100})?`
const WORDS = String.raw`\b(?:pull requests?|PRs?)\s{0,2}#?(\d{1,9})\b`

/** "pull request 12 of web" */
const BEFORE = new RegExp(
  String.raw`${WORDS}\s{1,3}(?:of|in|from|on|at)\s{1,3}(?:the\s{1,3})?[\x60*"]{0,2}(${REPO})`,
  "gi",
)
/** "acme/web#12", "web pull request 12" or an address that ends in web/pull/12 */
const AFTER = new RegExp(
  String.raw`(?<![\w.-])(${REPO})(?:\/pulls?\/(\d{1,9})\b|#(\d{1,9})\b|(?:['’]s)?[\x60*"]{0,2}\s{1,3}${WORDS})`,
  "gi",
)
const ALONE = new RegExp(WORDS, "gi")

/** `repo`: null where the text names none beside the number. */
type Named = { repo: string | null; number: number }

export function pullsIn(text: string): Named[] {
  const found: Named[] = []
  const word = (name: string) => /^[a-z]+$/i.test(name)
  let rest = text.replace(BEFORE, (_all, number: string, name: string) => {
    const repo = name.replace(/\.+$/, "")
    found.push({ repo, number: Number(number) })
    // "pull request 12 in time" names no repository.
    if (word(repo)) found.push({ repo: null, number: Number(number) })
    return " "
  })
  rest = rest.replace(
    AFTER,
    (_all, repo: string, path?: string, hash?: string, said?: string) => {
      const number = Number(path ?? hash ?? said)
      found.push({ repo, number })
      if (said && word(repo)) found.push({ repo: null, number })
      return " "
    },
  )
  for (const [, number] of rest.matchAll(ALONE)) {
    found.push({ repo: null, number: Number(number) })
  }
  return found
}

/** The text without them: a repository named there is not where the work is. */
export const withoutPulls = (text: string) =>
  text.replace(BEFORE, " ").replace(AFTER, " ")

/** Those whose pull requests Kaido can ask about. */
export const pullRepos = (db: Db, orgId: string): Promise<Repo[]> =>
  db.repo.findMany({
    where: { orgId, connection: { provider: "github" } },
    orderBy: { fullName: "asc" },
  })

/** The one with this name, in full or short. Null: none, or several. */
export function repoCalled(repos: Repo[], name: string): Repo | null {
  const found = repos.filter(({ fullName }) =>
    sameRepo(name.includes("/") ? fullName : shortRepo(fullName), name),
  )
  return found.length === 1 ? found[0]! : null
}

/** Each is asked of the forge. */
const LOOKED_UP = 5

export type NamedPull = {
  repo: string
  number: number
  state: "open" | "merged" | "closed"
}

/**
 * The pull requests that the team or a report names, as they are now. A report
 * names only those of its own app, unless trusted people wrote all.
 */
export async function namedPulls(
  db: Db,
  issue: { id: string; orgId: string; appId: string },
  said: { byTeam: string[]; inReports: string[] },
  trusted: boolean,
): Promise<NamedPull[]> {
  const read = (texts: string[], anywhere: boolean) =>
    texts.flatMap((text) =>
      pullsIn(text).map((named) => ({ ...named, anywhere })),
    )
  const named = [...read(said.byTeam, true), ...read(said.inReports, trusted)]
  if (named.length === 0) return []
  const repos = await pullRepos(db, issue.orgId)
  const links = await db.appRepo.findMany({ where: { appId: issue.appId } })
  const own = repos.filter(({ id }) => links.some((row) => row.repoId === id))
  const wanted = new Map<string, { repo: Repo; number: number }>()
  for (const { repo: name, number, anywhere } of named) {
    const repo = name
      ? repoCalled(repos, name)
      : own.length === 1
        ? own[0]!
        : null
    if (!repo || !(anywhere || own.includes(repo))) continue
    // "web PR 12", where the word is a repository, is not also the app's own.
    const elsewhere = named.some(
      (other) =>
        !name &&
        other.number === number &&
        other.repo !== null &&
        repoCalled(repos, other.repo) !== null,
    )
    if (!elsewhere) wanted.set(`${repo.id} ${number}`, { repo, number })
  }
  const found: NamedPull[] = []
  for (const { repo, number } of [...wanted.values()].slice(0, LOOKED_UP)) {
    if (await pullLeadsTo(db, { repoId: repo.id, number }, issue.id)) continue
    const linked = await forgeFor(db, repo.id)
    if (!linked.ok) continue
    const now = await linked.forge.getPullRequest(linked.repo, number)
    if (!now.ok) continue
    const { merged, state } = now.pullRequest
    found.push({
      repo: repo.fullName,
      number,
      state: merged ? "merged" : state,
    })
  }
  return found
}
