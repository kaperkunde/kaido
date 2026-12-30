import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeOpenPullRequest, RepoName } from "@/lib/core/contracts/forge"

import { looksLikeBot, onlyHeld } from "../bots"
import { forgeRequest, type ForgeClient, type ForgeResponse } from "../http"
import { parseRepoName } from "../repo-name"

/**
 * The open pull requests, over GraphQL: one request a page holds the checks and
 * conflicts too, where REST needs three requests for every pull request.
 */

const MAX_PAGES = 10

const QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequests(states: OPEN, first: 50, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title isDraft createdAt baseRefName headRefName isCrossRepository mergeable headRefOid
        mergeStateStatus reviewDecision
        author { login __typename }
        labels(first: 20) { nodes { name } }
        commits(last: 1) { nodes { commit { author { user { login } } statusCheckRollup { state contexts(first: 100) { totalCount nodes {
          __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state }
        } } } } } }
      }
    }
  }
}`

type Context =
  | {
      __typename: "CheckRun"
      name: string
      status: string
      conclusion: string | null
    }
  | { __typename: "StatusContext"; context: string; state: string }

type Node = {
  number: number
  title: string
  isDraft: boolean
  createdAt: string
  baseRefName: string
  headRefName: string
  headRefOid: string
  isCrossRepository: boolean
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN"
  mergeStateStatus?: string
  reviewDecision?: string | null
  author: { login: string; __typename: string } | null
  labels: { nodes: { name: string }[] } | null
  commits: {
    nodes: ({
      commit: {
        /** `user` is empty for a bot's or an unknown address's commit. */
        author?: { user: { login: string } | null } | null
        statusCheckRollup: {
          state: string
          contexts?: { totalCount: number; nodes: (Context | null)[] | null }
        } | null
      }
    } | null)[]
  }
}

type Answer = {
  data?: {
    repository?: {
      defaultBranchRef?: { name: string } | null
      pullRequests: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null }
        nodes: Node[]
      } | null
    } | null
  }
  errors?: { type?: string; path?: (string | number)[] }[]
}

/** GitHub.com has it at /graphql, an Enterprise server at /api/graphql. */
export const graphqlUrl = (restBase: string) =>
  `${restBase.replace(/\/api\/v3$/, "/api")}/graphql`

const CHECKS: Record<string, ForgeOpenPullRequest["checks"]> = {
  SUCCESS: "passed",
  FAILURE: "failed",
  ERROR: "failed",
  PENDING: "running",
  EXPECTED: "running",
}

const PASSED = new Set(["SUCCESS", "NEUTRAL", "SKIPPED", "STALE"])

/** One name for each check, by what became of it. */
function namesOf(contexts: Context[]) {
  const rows = contexts.map((row) =>
    row.__typename === "CheckRun"
      ? {
          name: row.name,
          pending: row.status !== "COMPLETED",
          passed: PASSED.has(row.conclusion ?? ""),
          cancelled: row.conclusion === "CANCELLED",
          skipped: row.conclusion === "SKIPPED",
        }
      : {
          name: row.context,
          pending: row.state === "PENDING" || row.state === "EXPECTED",
          passed: row.state === "SUCCESS",
          cancelled: false,
          skipped: false,
        },
  )
  const unique = (of: typeof rows) => [...new Set(of.map((row) => row.name))]
  // One that runs again, or ran, is there twice. One that was skipped did not.
  const others = new Set(
    rows.filter((row) => !row.cancelled && !row.skipped).map((row) => row.name),
  )
  return {
    ran: unique(rows),
    pending: unique(rows.filter((row) => row.pending)),
    failed: unique(
      rows.filter((row) => !row.pending && !row.passed && !row.cancelled),
    ),
    cancelled: unique(
      rows.filter((row) => row.cancelled && !others.has(row.name)),
    ),
  }
}

/** What the forge's rules say. Null: nothing, or it is still working it out. */
const RULES: Record<string, ForgeOpenPullRequest["rules"]> = {
  BLOCKED: "blocked",
  BEHIND: "behind",
}
const REVIEWS: Record<string, ForgeOpenPullRequest["review"]> = {
  CHANGES_REQUESTED: "changes",
  REVIEW_REQUIRED: "required",
}

function toPull(node: Node, refused: boolean): ForgeOpenPullRequest {
  const rollup = node.commits.nodes[0]?.commit.statusCheckRollup
  const state = rollup?.state
  const contexts = (rollup?.contexts?.nodes ?? []).filter((row) => row !== null)
  const { ran, pending, failed, cancelled } = namesOf(contexts)
  const said = state
    ? (CHECKS[state] ?? "unknown")
    : refused
      ? "unknown"
      : "none"
  const whole =
    said === "none" || rollup?.contexts?.totalCount === contexts.length
  // GitHub adds a cancelled one up as a failure.
  const checks =
    said === "failed" && whole && ran.length > 0 && failed.length === 0
      ? pending.length > 0
        ? "running"
        : cancelled.length > 0
          ? "cancelled"
          : "passed"
      : said
  const author = node.author?.login ?? "ghost"
  return {
    number: node.number,
    title: node.title,
    author,
    isBot: node.author?.__typename === "Bot" || looksLikeBot(author),
    draft: node.isDraft,
    base: node.baseRefName,
    head: node.headRefName,
    ownBranch: !node.isCrossRepository,
    headSha: node.headRefOid,
    headByPerson: Boolean(node.commits.nodes[0]?.commit.author?.user),
    labels: (node.labels?.nodes ?? []).map((label) => label.name),
    checks:
      checks === "running" && whole && onlyHeld(pending) ? "held" : checks,
    pending,
    failed,
    cancelled,
    ...(whole ? { ran } : {}),
    review: REVIEWS[node.reviewDecision ?? ""] ?? null,
    rules: RULES[node.mergeStateStatus ?? ""] ?? null,
    conflicts:
      node.mergeable === "UNKNOWN" ? null : node.mergeable === "CONFLICTING",
    createdAt: new Date(node.createdAt),
  }
}

/** A GraphQL refusal comes with status 200. Its words are never passed on. */
export function refusal(errors: NonNullable<Answer["errors"]>, what: string) {
  const types = errors.map((error) => error.type)
  if (types.includes("RATE_LIMITED")) {
    return fail("RATE_LIMITED", "GitHub is rate limiting. Try again later.")
  }
  if (types.includes("NOT_FOUND")) {
    return fail("NOT_FOUND", "GitHub cannot find that, or has no access.")
  }
  if (types.includes("FORBIDDEN")) {
    return fail("FORBIDDEN", "GitHub does not allow that: check permissions.")
  }
  return fail("UNAVAILABLE", `GitHub could not list ${what}.`)
}

// Its own function: the cursor it takes comes from what it last answered.
const askPage = (
  client: ForgeClient,
  variables: { owner?: string; name?: string; after: string | null },
): Promise<Result<ForgeResponse<Answer>>> =>
  forgeRequest<Answer>(client, "POST", graphqlUrl(client.base), {
    query: QUERY,
    variables,
  })

const BODIES_AT_ONCE = 50

/**
 * The drafts with their descriptions. Asked for by themselves, as those of
 * updates are long and nobody needs them. A refusal only leaves them out.
 */
async function withBodies(
  client: ForgeClient,
  [owner, name]: [string, string],
  pulls: ForgeOpenPullRequest[],
): Promise<ForgeOpenPullRequest[]> {
  const drafts = pulls.filter((pull) => pull.draft).map((pull) => pull.number)
  const bodies = new Map<number, string>()
  for (let at = 0; at < drafts.length; at += BODIES_AT_ONCE) {
    const fields = drafts
      .slice(at, at + BODIES_AT_ONCE)
      .map(
        (number) =>
          `p${number}: pullRequest(number: ${number}) { number body }`,
      )
    const response = await forgeRequest<{
      data?: {
        repository?: Record<
          string,
          { number: number; body: string | null } | null
        > | null
      } | null
    }>(client, "POST", graphqlUrl(client.base), {
      query: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields.join(" ")} } }`,
      variables: { owner, name },
    })
    if (!response.ok) break
    for (const row of Object.values(response.data.data?.repository ?? {})) {
      if (row) bodies.set(row.number, row.body ?? "")
    }
  }
  return pulls.map((pull) => {
    const body = pull.draft ? bodies.get(pull.number) : undefined
    return body === undefined ? pull : { ...pull, body }
  })
}

export async function listGithubPulls(
  client: ForgeClient,
  repo: RepoName,
): Promise<
  Result<{
    pullRequests: ForgeOpenPullRequest[]
    truncated: boolean
    defaultBranch: string | null
  }>
> {
  const name = parseRepoName(repo)
  if (!name) return fail("INVALID", "That is not a repository name.")
  const [owner, repository] = name.split("/")
  const pullRequests: ForgeOpenPullRequest[] = []
  let after: string | null = null
  let defaultBranch: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await askPage(client, { owner, name: repository, after })
    if (!response.ok) return response
    const { data, errors = [] } = response.data
    const found = data?.repository?.pullRequests
    // Refused checks alone (an older installation) still leave the list.
    const onlyChecks = errors.every((error) =>
      error.path?.includes("statusCheckRollup"),
    )
    if (!found || !onlyChecks) return refusal(errors, "the pull requests")
    defaultBranch = data?.repository?.defaultBranchRef?.name ?? defaultBranch
    pullRequests.push(
      ...found.nodes.map((node) => toPull(node, errors.length > 0)),
    )
    after = found.pageInfo.hasNextPage ? found.pageInfo.endCursor : null
    if (!after) break
  }
  return ok({
    pullRequests: await withBodies(client, [owner!, repository!], pullRequests),
    truncated: after !== null,
    defaultBranch,
  })
}
