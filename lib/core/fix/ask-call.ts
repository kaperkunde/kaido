import {
  bearerToken,
  clientIpFromHeaders,
  type RateLimit,
} from "@kaperkunde/security"

import type { Ask, AskAction } from "@/lib/core/contracts/ask"
import type { FixerPoll } from "@/lib/core/contracts/fixer"
import {
  hashIp,
  limited,
  problemResponse,
  readBody,
} from "@/lib/core/intake/api"
import { PULL_BUSY } from "@/lib/core/pulls/store"
import { ASK_KEY_PREFIX, hashToken, newToken } from "@/lib/core/security/tokens"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import { Prisma } from "@/lib/generated/prisma/client"
import type { FixState } from "@/lib/generated/prisma/enums"

import { ABANDON_MARK, readAbandon, readSaid } from "./abandon"
import {
  ASK_MARK,
  checkForm,
  ISSUE_ASKS,
  PULL_ASKS,
  readStored,
  splitForm,
} from "./ask"
import { recordedLimit, saysLimit } from "./limit"

/**
 * `POST /api/v1/ask`: a session at work asks a person, and hears at once what
 * is wrong with its form. The form is only kept here. It becomes a question
 * when the turn ends, by the way a form in the last message takes, so the two
 * are one card. Whoever holds the key can do no more than put words on that
 * card: the call reads nothing and starts nothing.
 */

export type AskCall = { url: string; key: string }
type Of = { fixRunId: string } | { pullRunId: string }

/** Good and bad ones, each time the session is started or sent on. */
export const ASK_CALLS_MAX = 10
/** For guessing keys. Sessions may share an address. */
const IP_LIMIT: RateLimit = { max: 120, windowMs: 60_000 }

/** The states in which a session is at work. */
const FIX_AT_WORK: FixState[] = ["starting", "session_running", "blocked"]

/**
 * A new key for the run's next session; the one before stops working. Null
 * where a cloud session cannot reach this install or would send the key in the
 * open: it then asks in its last message.
 */
export async function newAskCall(db: Db, of: Of): Promise<AskCall | null> {
  await db.askKey.deleteMany({ where: of })
  const url = absolute(paths.apiAsk())
  if (!url.startsWith("https://")) return null
  const { token, hash } = newToken(ASK_KEY_PREFIX)
  await db.askKey.create({ data: { ...of, keyHash: hash } })
  return { url, key: token }
}

/** The task as it is stored and shown. */
export const withoutKey = (task: string, call: AskCall | null) =>
  call ? task.replaceAll(call.key, "[the key of this run]") : task

/** Its session is sent on: what it asked before has been answered. */
export async function mayAskAgain(db: Db, of: Of, keep: boolean) {
  await db.askKey.updateMany({
    where: of,
    data: { calls: 0, ...(keep ? {} : { asked: Prisma.DbNull }) },
  })
}

export async function askedByCall(db: Db, of: Of): Promise<Ask | null> {
  const row = await db.askKey.findFirst({ where: of, select: { asked: true } })
  return readStored(row?.asked)
}

/** For a task, right after the form and how to end with it. */
export const askCallRules = ({ url, key }: AskCall) =>
  [
    `- Send that form to Kaido before you end with needs_person: it checks it at once. Write the JSON, without ${ASK_MARK}, to a file outside the repository, and run:`,
    `  curl -sS -m 30 ${url} -H 'Authorization: Bearer ${key}' -H 'Content-Type: application/json' --data-binary @<file>`,
    `  Put right what it says is wrong and send it again. Once it answers "asked": true, end as above, but leave the form out of the message. If the call cannot be made or keeps failing, keep the form in the message.`,
    "  The key is a secret of this session: never write it anywhere else.",
  ].join("\n")

const FALLBACK = `Put the form after ${ASK_MARK} at the end of your last message instead.`

/** Whether the form can be read back once it is part of a stored note. */
const survives = (ask: Ask, allowed: AskAction[]) =>
  readSaid(
    readAbandon(
      `${ABANDON_MARK} needs_person\n${ASK_MARK} ${JSON.stringify(ask)}`,
    )?.note ?? null,
    allowed,
  ).ask !== null

export async function handleAsk(db: Db, request: Request): Promise<Response> {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const refused = limited(`ask:ip:${ip}`, IP_LIMIT)
  if (refused) return refused

  const key = bearerToken(request.headers.get("authorization"))
  const row = key?.startsWith(ASK_KEY_PREFIX)
    ? await db.askKey.findUnique({ where: { keyHash: hashToken(key) } })
    : null
  if (!row) {
    return problemResponse(
      401,
      "UNAUTHORIZED",
      `That key is not valid, or its run has ended. ${FALLBACK}`,
      { headers: { "www-authenticate": "Bearer" } },
    )
  }
  const atWork = {
    id: row.id,
    OR: [
      { fixRun: { state: { in: FIX_AT_WORK } } },
      { pullRun: { state: { in: PULL_BUSY } } },
    ],
  }
  const idle = () =>
    problemResponse(409, "CONFLICT", "No session of this run is at work.")
  if ((await db.askKey.count({ where: atWork })) === 0) return idle()
  // Counted in the database: a restart gives no new ones.
  const counted = await db.askKey.updateMany({
    where: { id: row.id, calls: { lt: ASK_CALLS_MAX } },
    data: { calls: { increment: 1 } },
  })
  if (counted.count === 0) {
    return problemResponse(429, "RATE_LIMITED", `Too many calls. ${FALLBACK}`)
  }

  const raw = await readBody(request)
  if (raw === null) {
    return problemResponse(413, "INVALID", "The request is too large.")
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return problemResponse(400, "INVALID", "The body is not valid JSON.")
  }
  const allowed = row.fixRunId ? ISSUE_ASKS : PULL_ASKS
  const { ask, problems } = checkForm(body, allowed)
  if (!ask) return problemResponse(400, "INVALID", problems.join("; "))
  if (!survives(ask, allowed)) {
    return problemResponse(
      400,
      "INVALID",
      "The form is too long, or holds what looks like a secret. Say it in fewer and plainer words.",
    )
  }
  // The run may have ended or stopped meanwhile.
  const { count } = await db.askKey.updateMany({
    where: atWork,
    data: { asked: ask },
  })
  if (count === 0) return idle()
  return Response.json({
    asked: true,
    next: `Now end your turn with ${ABANDON_MARK} needs_person and what you checked and found, without the form.`,
  })
}

const NEEDS_PERSON = /^KAIDO-ABANDON: needs_person[ \t]*$/

/**
 * What the session said, with the form it sent by a call in its last message,
 * as if it had written it there. A whole form in the message is newer and
 * counts instead. Where it ended in another way that Kaido knows, it no longer
 * asks. `completing`: it was only to send the form again.
 */
export function withAsked<Poll extends FixerPoll>(
  poll: Poll,
  asked: Ask | null,
  {
    allowed,
    isEnd,
    completing = false,
    now,
  }: {
    allowed: AskAction[]
    isEnd: (text: string) => boolean
    completing?: boolean
    now: Date
  },
): Poll {
  if (!asked) return poll
  const text = poll.lastMessage?.text.trim() ?? ""
  const [first = "", ...rest] = text.split(/\r\n?|\n/)
  const asks = NEEDS_PERSON.test(first)
  if (!asks) {
    // The newest words of one at work need not be its last.
    if (poll.state === "working" && !completing) return poll
    if (isEnd(text)) return poll
    // Stopped by the usage limit, it goes on later.
    if (saysLimit(text) || recordedLimit(poll, now)) return poll
  }
  const body = asks ? rest.join("\n").trim() : text
  const own = readSaid(body, allowed).ask
  if (asks && own) return poll
  const said = [
    ...(asks || !completing ? [`${ABANDON_MARK} needs_person`] : []),
    splitForm(body)?.rest ?? body,
    `${ASK_MARK} ${JSON.stringify(own ?? asked)}`,
  ]
  return {
    ...poll,
    lastMessage: {
      ...poll.lastMessage,
      text: said.filter(Boolean).join("\n"),
    },
  }
}
