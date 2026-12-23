import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { RepoName } from "@/lib/core/contracts/forge"

import { forgeRequest, type ForgeClient } from "../http"
import { parseRepoName } from "../repo-name"
import { graphqlUrl, refusal } from "./pulls"

/** What says whether a pull request may be closed without asking anybody. */

export const STANDING_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      isCrossRepository
      author { __typename login }
      timelineItems(itemTypes: [REOPENED_EVENT], first: 1) { totalCount }
    }
  }
}`

type Answer = {
  data?: {
    repository?: {
      pullRequest: {
        isCrossRepository: boolean
        author: { __typename: string; login: string } | null
        timelineItems: { totalCount: number }
      } | null
    } | null
  }
  errors?: { type?: string; path?: (string | number)[] }[]
}

export async function readGithubStanding(
  client: ForgeClient,
  repo: RepoName,
  number: number,
): Promise<Result<{ byTeam: boolean; reopened: boolean }>> {
  const name = parseRepoName(repo)
  if (!name) return fail("INVALID", "That is not a repository name.")
  const [owner, repository] = name.split("/")
  const response = await forgeRequest<Answer>(
    client,
    "POST",
    graphqlUrl(client.base),
    { query: STANDING_QUERY, variables: { owner, name: repository, number } },
  )
  if (!response.ok) return response
  const { data, errors = [] } = response.data
  const pull = data?.repository?.pullRequest
  if (!pull || errors.length > 0) return refusal(errors, "who opened it")
  const reopened = pull.timelineItems.totalCount > 0
  const { author } = pull
  if (pull.isCrossRepository || !author) return ok({ byTeam: false, reopened })
  // An app that pushed to a branch here was given that right by the team.
  if (author.__typename === "Bot") return ok({ byTeam: true, reopened })
  if (author.__typename !== "User") return ok({ byTeam: false, reopened })
  // Not `authorAssociation`: that hides private members from an App.
  const may = await forgeRequest<{ permission: string }>(
    client,
    "GET",
    `/repos/${name}/collaborators/${encodeURIComponent(author.login)}/permission`,
  )
  if (!may.ok) {
    return may.code === "NOT_FOUND" ? ok({ byTeam: false, reopened }) : may
  }
  const byTeam = ["admin", "write"].includes(may.data.permission)
  return ok({ byTeam, reopened })
}
