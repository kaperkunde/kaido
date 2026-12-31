import {
  bearerToken,
  clientIpFromHeaders,
  type RateLimit,
} from "@kaperkunde/security"

import { askJsonSchema } from "@/lib/core/fix/ask"
import { hashIp, limited, problemResponse } from "@/lib/core/intake/api"
import {
  hashToken,
  newToken,
  TRIAGE_READ_PREFIX,
} from "@/lib/core/security/tokens"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"

import { asksFor } from "./answer"
import {
  DELIVERY_BRIEF,
  DUPLICATE_BRIEF,
  HOLD_BRIEF,
  HUMAN_REVIEW_BRIEF,
  READS_BRIEF,
} from "./prompt"
import { lookAt, type Looked } from "./run"
import { sessionMayRead } from "./who-reads"

/**
 * `GET /api/v1/triage/<topic>`: what a session that judges an issue looks up,
 * in place of a task that holds it all. Some topics are the longer rules, and
 * two are of the issue: the other repositories, and the instructions for the
 * fixer. So it takes a token. That one is in the task, which a provider keeps:
 * it changes nothing, opens only what the task itself could hold, and works
 * only while its session does.
 */

type Topic = {
  /** When to look it up, for the task. */
  when: string
  /** Null: this issue has none. */
  text: (looked: Looked) => string | null
}

const TOPICS = {
  duplicate: {
    when: "before you choose duplicate of a closed issue. It says when that one is opened again (reopen).",
    text: () => DUPLICATE_BRIEF,
  },
  hold: {
    when: "before you make this issue wait for another one or for a pull request.",
    text: () => HOLD_BRIEF,
  },
  human_review: {
    when: "always before you choose human_review. It has the form of ask, the card that the person sees.",
    text: ({ repoIds }) =>
      `${HUMAN_REVIEW_BRIEF}\n\nask is an object that fits this schema:\n${JSON.stringify(askJsonSchema(asksFor(repoIds.length > 0)))}`,
  },
  repositories: {
    when: "before a fix that needs more than the repository you pick: it follows what other code does, such as an app and its server, a part of the work belongs elsewhere, or the rules or the instructions for the fixer name another repository. Also before you close or hold an issue, or ask, because something is not in this app.",
    text: ({ elsewhere, readNames }) =>
      elsewhere &&
      [...(readNames.length > 0 ? [READS_BRIEF] : []), elsewhere].join("\n\n"),
  },
  fixer_instructions: {
    when: "before you ask anybody about how something is to be done, and before you suggest a comment for the fixer: the team may have settled it there.",
    text: ({ instructions }) => instructions,
  },
  delivery: {
    when: "before a fix, where the rules say how one lands.",
    text: ({ canChooseDelivery }) =>
      canChooseDelivery ? DELIVERY_BRIEF : null,
  },
} satisfies Record<string, Topic>

const NAMES = Object.keys(TOPICS) as (keyof typeof TOPICS)[]

/** Those there are for an issue. */
const topicsOf = (looked: Looked) =>
  NAMES.filter((name) => TOPICS[name].text(looked) !== null)

export type DocsCall = { token: string; hash: string }

/** Null where a session cannot reach this install, or not safely. */
export function newDocsCall(): DocsCall | null {
  if (!absolute(paths.apiTriageDocs("x")).startsWith("https://")) return null
  const { token, hash } = newToken(TRIAGE_READ_PREFIX)
  return { token, hash }
}

/** For a task: what there is to look up, when and how. */
export const docsRules = (looked: Looked, { token }: DocsCall) =>
  [
    "Topics. Look one up before you do what its line says, and only then. It belongs to these rules. This is the one command you may run, and it only reads:",
    `  curl -fsS -m 30 -H 'Authorization: Bearer ${token}' ${absolute(paths.apiTriageDocs("<topic>"))}`,
    "If it fails, judge without it.",
    ...topicsOf(looked).map((name) => `- ${name}: ${TOPICS[name].when}`),
  ].join("\n")

/** For guessing tokens. Sessions may share an address. */
const IP_LIMIT: RateLimit = { max: 120, windowMs: 60_000 }
/** Of one session: each read looks at the whole issue. */
const TOKEN_LIMIT: RateLimit = { max: 30, windowMs: 60_000 }

export async function handleTriageDocs(
  db: Db,
  request: Request,
  name: string,
): Promise<Response> {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const many = limited(`triage-docs:ip:${ip}`, IP_LIMIT)
  if (many) return many

  const given = bearerToken(request.headers.get("authorization"))
  const docsHash = given?.startsWith(TRIAGE_READ_PREFIX)
    ? hashToken(given)
    : null
  const row =
    docsHash &&
    (await db.triageSession.findFirst({
      where: { docsHash, state: { in: ["starting", "running"] } },
    }))
  if (!row) {
    return problemResponse(
      401,
      "UNAUTHORIZED",
      "That is not valid, or its session has ended.",
      { headers: { "www-authenticate": "Bearer" } },
    )
  }
  const often = limited(`triage-docs:row:${row.id}`, TOKEN_LIMIT)
  if (often) return often

  const looked = await lookAt(db, row.issueId, new Date(), { forSession: true })
  // Somebody who isn't trusted may have joined in since it started.
  if (!looked || !(await sessionMayRead(db, row.issueId))) {
    return problemResponse(
      409,
      "CONFLICT",
      "This issue is no longer yours to judge.",
    )
  }
  const topics = topicsOf(looked)
  const topic = topics.find((one) => one === name)
  if (!topic) {
    return problemResponse(
      404,
      "NOT_FOUND",
      `There is no such topic. There are: ${topics.join(", ")}.`,
    )
  }
  return new Response(`${TOPICS[topic].text(looked)}\n`, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  })
}
