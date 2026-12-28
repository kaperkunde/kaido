import { ok, type Result } from "@kaperkunde/next-kit"

import { forgeRequest, type ForgeClient } from "../http"
import { graphqlUrl, refusal } from "./pulls"

/** Which cancelled checks something else than their own time limit ended. */

export const STOPPED_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on CheckRun { id annotations(first: 20) { nodes { message } } }
  }
}`

/** As many as GitHub takes in one request. */
const IDS_MAX = 100
/** What GitHub notes on a job that ran for longer than it may. */
const TIME_LIMIT = /exceeded the maximum execution time/i

type Answer = {
  data?: {
    nodes?:
      | ({
          id?: string
          annotations?: { nodes: ({ message: string } | null)[] | null } | null
        } | null)[]
      | null
  } | null
  errors?: { type?: string }[]
}

/** By node id. One that GitHub does not tell about is left out: it failed. */
export async function readStopped(
  client: ForgeClient,
  ids: string[],
): Promise<Result<{ stopped: Set<string> }>> {
  const stopped = new Set<string>()
  if (ids.length === 0) return ok({ stopped })
  const response = await forgeRequest<Answer>(
    client,
    "POST",
    graphqlUrl(client.base),
    { query: STOPPED_QUERY, variables: { ids: ids.slice(0, IDS_MAX) } },
  )
  if (!response.ok) {
    // Asked again soon: a guess would set the fixer to work.
    return response.code === "UNAVAILABLE" || response.code === "RATE_LIMITED"
      ? response
      : ok({ stopped })
  }
  const { data, errors = [] } = response.data
  if (errors.some((error) => error.type === "RATE_LIMITED")) {
    return refusal(errors, "the checks")
  }
  for (const node of data?.nodes ?? []) {
    const notes = node?.annotations?.nodes
    if (!node?.id || !notes) continue
    if (!notes.some((note) => TIME_LIMIT.test(note?.message ?? ""))) {
      stopped.add(node.id)
    }
  }
  return ok({ stopped })
}
