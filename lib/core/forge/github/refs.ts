import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeBranch, RepoName } from "@/lib/core/contracts/forge"

import { forgeRequest, type ForgeClient, type ForgeResponse } from "../http"
import { parseRepoName } from "../repo-name"
import { graphqlUrl, refusal } from "./pulls"

/**
 * Every branch with its last commit and whether a pull request has it, over
 * GraphQL: REST needs two requests a branch for that.
 */

const MAX_PAGES = 40

export const REFS_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/heads/", first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        name
        associatedPullRequests(first: 1) { totalCount }
        target { ... on Commit {
          oid messageHeadline committedDate
          associatedPullRequests(first: 1) { totalCount }
        } }
      }
    }
  }
}`

type Count = { totalCount: number } | null

type Answer = {
  data?: {
    repository?: {
      refs: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null }
        nodes: {
          name: string
          associatedPullRequests: Count
          target: {
            oid: string
            messageHeadline: string
            committedDate: string
            associatedPullRequests: Count
          }
        }[]
      } | null
    } | null
  }
  errors?: { type?: string }[]
}

// Its own function: the cursor it takes comes from what it last answered.
const askPage = (
  client: ForgeClient,
  variables: { owner?: string; name?: string; after: string | null },
): Promise<Result<ForgeResponse<Answer>>> =>
  forgeRequest<Answer>(client, "POST", graphqlUrl(client.base), {
    query: REFS_QUERY,
    variables,
  })

export async function listGithubBranches(
  client: ForgeClient,
  repo: RepoName,
): Promise<Result<{ branches: ForgeBranch[]; truncated: boolean }>> {
  const parsed = parseRepoName(repo)
  if (!parsed) return fail("INVALID", "That is not a repository name.")
  const [owner, name] = parsed.split("/")
  const branches: ForgeBranch[] = []
  let after: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const response = await askPage(client, { owner, name, after })
    if (!response.ok) return response
    const { data, errors = [] } = response.data
    const refs = data?.repository?.refs
    // With a part refused, a branch could seem to have no pull request.
    if (!refs || errors.length > 0) return refusal(errors, "the branches")
    for (const { name, associatedPullRequests, target } of refs.nodes) {
      branches.push({
        name,
        sha: target.oid,
        headline: target.messageHeadline,
        committedAt: new Date(target.committedDate),
        inPull: [associatedPullRequests, target.associatedPullRequests].some(
          (count) => (count?.totalCount ?? 0) > 0,
        ),
      })
    }
    after = refs.pageInfo.hasNextPage ? refs.pageInfo.endCursor : null
    if (!after) break
  }
  return ok({ branches, truncated: after !== null })
}
