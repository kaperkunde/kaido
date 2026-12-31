import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeCheckHistory, RepoName } from "@/lib/core/contracts/forge"

import { forgeRequest, type ForgeClient } from "../http"
import { parseRepoName } from "../repo-name"
import { graphqlUrl, refusal } from "./pulls"

/**
 * Which checks normally run on a pull request, from what did run. GitHub runs
 * no `pull_request` workflows while there are conflicts, so a commit that
 * solves them says nothing about which should show on it.
 */

/** Shown only with `actions: read` on some installs: without it, no matter. */
const OPTIONAL = "workflowRun"

export const HISTORY_QUERY = `query($owner: String!, $name: String!, $number: Int!, $base: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 20) { nodes { commit { ...Ran } } }
    }
    pullRequests(states: MERGED, baseRefName: $base, first: 5, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes { commits(last: 1) { nodes { commit { ...Ran } } } }
    }
  }
}
fragment Ran on Commit {
  oid
  statusCheckRollup { contexts(first: 100) { totalCount nodes {
    __typename
    ... on CheckRun { name checkSuite { workflowRun { event } } }
    ... on StatusContext { context }
  } } }
}`

type Nodes<T> = { nodes: (T | null)[] | null } | null

type Context =
  | {
      __typename: "CheckRun"
      name: string
      checkSuite?: { workflowRun?: { event: string } | null } | null
    }
  | { __typename: "StatusContext"; context: string }

type Commit = {
  oid: string
  statusCheckRollup: {
    contexts: { totalCount: number } & NonNullable<Nodes<Context>>
  } | null
}

type Commits = Nodes<{ commit: Commit }>

type Answer = {
  data?: {
    repository?: {
      pullRequest: { commits: Commits } | null
      pullRequests: Nodes<{ commits: Commits }>
    } | null
  }
  errors?: { type?: string; path?: (string | number)[] }[]
}

const listOf = <T>(from: Nodes<T>): T[] =>
  (from?.nodes ?? []).filter((node) => node !== null)

/** What ran on a commit, or null where not all of it is known. */
function ranOn({ statusCheckRollup: rollup }: Commit) {
  if (!rollup) return { names: [], whole: false }
  const contexts = listOf<Context>(rollup.contexts)
  if (contexts.length !== rollup.contexts.totalCount) return null
  return {
    names: [
      ...new Set(
        contexts.map((row) =>
          row.__typename === "CheckRun" ? row.name : row.context,
        ),
      ),
    ],
    /** Its `pull_request` workflows ran: it had no conflicts then. */
    whole: contexts.some(
      (row) =>
        row.__typename === "CheckRun" &&
        row.checkSuite?.workflowRun?.event === "pull_request",
    ),
  }
}

export async function readGithubHistory(
  client: ForgeClient,
  repo: RepoName,
  { number, base, except }: { number: number; base: string; except: string },
): Promise<Result<ForgeCheckHistory>> {
  const name = parseRepoName(repo)
  if (!name) return fail("INVALID", "That is not a repository name.")
  const [owner, repository] = name.split("/")
  const response = await forgeRequest<Answer>(
    client,
    "POST",
    graphqlUrl(client.base),
    {
      query: HISTORY_QUERY,
      variables: { owner, name: repository, number, base },
    },
  )
  if (!response.ok) return response
  const { data, errors = [] } = response.data
  const found = data?.repository
  if (
    !found?.pullRequest ||
    !found.pullRequests ||
    !errors.every((error) => error.path?.includes(OPTIONAL))
  ) {
    return refusal(errors, "which checks normally run")
  }
  const own = listOf(found.pullRequest.commits)
    .filter(({ commit }) => commit.oid !== except)
    .map(({ commit }) => ({ oid: commit.oid, ran: ranOn(commit) }))
    .findLast(({ ran }) => ran?.whole)
  const merged = listOf(found.pullRequests).flatMap((pull) => {
    const [last] = listOf(pull.commits)
    const ran = last ? ranOn(last.commit) : null
    return last && ran ? [{ oid: last.commit.oid, names: ran.names }] : []
  })
  return ok({
    own: own?.ran?.names ?? null,
    merged: merged.map(({ names }) => names),
    commits: [...(own ? [own] : []), ...merged].map(({ oid }) => oid),
  })
}
