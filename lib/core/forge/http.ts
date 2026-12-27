import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { publicFetch } from "@kaperkunde/security/net"

import { oneLine } from "@/lib/core/fix/claude-sessions"
import { scrub } from "@/lib/core/fix/scrub"

/**
 * One request to a forge's REST API. Failures are returned with a fixed
 * message: never the response body, a header or the token. Who needs the
 * forge's own reason asks for it (`onRefused`).
 */

export type ForgeFetch = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body?: string
  },
  /** The address was typed by a person: public addresses only. */
  userGiven: boolean,
) => Promise<Response>

const TIMEOUT_MS = 15_000
const MAX_PAGES = 20

const defaultFetch: ForgeFetch = async (url, init, userGiven) =>
  userGiven
    ? await publicFetch(url, { ...init, timeoutMs: TIMEOUT_MS })
    : await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })

let current = defaultFetch

/** Tests: send requests elsewhere. Call without an argument to undo. */
export function setForgeFetch(next?: ForgeFetch): void {
  current = next ?? defaultFetch
}

export type ForgeClient = {
  /** "GitHub" or "Forgejo", for messages. */
  name: string
  /** The API's root, without a trailing slash. */
  base: string
  userGiven: boolean
  /** The whole Authorization header. */
  authorization(): Promise<Result<{ value: string }>>
}

export type ForgeResponse<T> = { data: T; headers: Headers }

function failure(name: string, response: Response) {
  const { status, headers } = response
  if (
    status === 429 ||
    (status === 403 &&
      (headers.get("x-ratelimit-remaining") === "0" ||
        headers.has("retry-after")))
  ) {
    return fail("RATE_LIMITED", `${name} is rate limiting. Try again later.`)
  }
  if (status === 401) {
    return fail("UNAUTHORIZED", `${name} rejected the sign-in.`)
  }
  if (status === 403) {
    return fail("FORBIDDEN", `${name} does not allow that: check permissions.`)
  }
  if (status === 404 || status === 410) {
    return fail("NOT_FOUND", `${name} cannot find that, or has no access.`)
  }
  if (status === 405 || status === 409) {
    return fail("CONFLICT", `${name} cannot do that in its current state.`)
  }
  if (status === 422) return fail("INVALID", `${name} refused the request.`)
  return fail("UNAVAILABLE", `${name} answered with status ${status}.`)
}

/**
 * The forge's own sentence on why it refused. Untrusted, short and one line,
 * without anything that looks like a secret.
 */
function reasonIn(text: string): string | null {
  try {
    const { message } = Object(JSON.parse(text)) as { message?: unknown }
    return typeof message === "string" ? oneLine(scrub(message)) || null : null
  } catch {
    return null
  }
}

export async function forgeRequest<T>(
  client: ForgeClient,
  method: string,
  path: string,
  body?: unknown,
  accept = "application/json",
  /** Gets the forge's own reason, where it matters to a person. */
  onRefused?: (said: string | null) => void,
): Promise<Result<ForgeResponse<T>>> {
  const auth = await client.authorization()
  if (!auth.ok) return auth
  const url = path.startsWith("http") ? path : `${client.base}${path}`
  let response: Response
  let text: string
  try {
    response = await current(
      url,
      {
        method,
        headers: {
          accept,
          "user-agent": "kaido",
          ...(auth.value ? { authorization: auth.value } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      client.userGiven,
    )
    text = await response.text()
  } catch {
    return fail("UNAVAILABLE", `${client.name} could not be reached.`)
  }
  if (!response.ok) {
    onRefused?.(reasonIn(text))
    return failure(client.name, response)
  }
  try {
    const data = (text ? JSON.parse(text) : null) as T
    return ok({ data, headers: response.headers })
  } catch {
    return fail("UNAVAILABLE", `${client.name} sent an unreadable answer.`)
  }
}

/** The next page in a Link header, on the same origin only. */
function nextPage(headers: Headers, base: string): string | null {
  const match = /<([^>]+)>\s*;\s*rel="next"/.exec(headers.get("link") ?? "")
  if (!match?.[1]) return null
  try {
    return new URL(match[1]).origin === new URL(base).origin ? match[1] : null
  } catch {
    return null
  }
}

/**
 * Every page of a list. `pick` takes the rows out of a page. A list longer
 * than MAX_PAGES is cut off and says so.
 */
export async function forgeList<T>(
  client: ForgeClient,
  path: string,
  pick: (data: unknown) => T[] = (data) => data as T[],
): Promise<Result<{ rows: T[]; truncated: boolean }>> {
  const rows: T[] = []
  let next: string | null = path
  for (let page = 0; next && page < MAX_PAGES; page++) {
    const response: Result<ForgeResponse<unknown>> = await forgeRequest(
      client,
      "GET",
      next,
    )
    if (!response.ok) return response
    rows.push(...pick(response.data))
    next = nextPage(response.headers, client.base)
  }
  return ok({ rows, truncated: next !== null })
}
