import { fail, ok, type Result } from "@kaperkunde/next-kit"
import {
  bearerToken,
  clientIpFromHeaders,
  type RateLimit,
} from "@kaperkunde/security"

import type { Ask, AskAction } from "@/lib/core/contracts/ask"
import type { FixerPoll } from "@/lib/core/contracts/fixer"
import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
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
import {
  Prisma,
  type AskKey,
  type FixRun,
  type PullRun,
} from "@/lib/generated/prisma/client"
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
import { readFindings } from "./findings"
import { saysLimit } from "./limit"

/**
 * `POST /api/v1/ask`: a session at work asks a person, and hears at once what
 * is wrong with its form. The form is only kept here. It becomes a question
 * when the turn ends, by the way a form in the last message takes, so the two
 * are one card. Whoever holds the key can do no more than put words on that
 * card: the call reads nothing and starts nothing.
 *
 * With the same key a session says how it ends through the tools of
 * `lib/core/session-mcp.ts`, where it has those. That is kept and read the same
 * way.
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
    data: {
      calls: 0,
      ...(keep ? {} : { asked: Prisma.DbNull, said: null, askedAt: null }),
    },
  })
}

/** The question it sent, or how it said by a tool that it ends, and when. */
export type Asked = { ask: Ask | null; said: string | null; at: Date | null }

export async function askedByCall(db: Db, of: Of): Promise<Asked | null> {
  const row = await db.askKey.findFirst({
    where: of,
    select: { asked: true, said: true, askedAt: true },
  })
  const ask = readStored(row?.asked)
  const said = row?.said ?? null
  return ask || said ? { ask, said, at: row?.askedAt ?? null } : null
}

export const NOT_PUSHED = ok({ pushed: false })

type Linked = { forge: ForgeAdapter; repo: RepoName }
type Work = {
  branch: string
  /** What was there before its work. */
  from: string
  /** Files that alone are no work. */
  except?: string[]
}

const unknown = (failed: { code: string; message: string }) =>
  failed.code === "UNAVAILABLE" || failed.code === "RATE_LIMITED"
    ? fail("UNAVAILABLE", failed.message)
    : NOT_PUSHED

/**
 * Whether the session pushed more work after it asked: then it went on by
 * itself. Only a forge that may answer later is a failure. Where it cannot
 * say, nothing was pushed as far as is known, so the question stays.
 */
export async function pushedSince(
  linked: Linked,
  at: Date | null,
  work: Work,
): Promise<Result<{ pushed: boolean }>> {
  if (!at) return NOT_PUSHED
  const last = await linked.forge.readLastPush(linked.repo, work.branch)
  if (!last.ok) return unknown(last)
  if (!last.push || !(last.push.at > at)) return NOT_PUSHED
  return pushedWork(linked, work)
}

/** Whether there is work of the session on its branch, whenever it came. */
export async function pushedWork(
  { forge, repo }: Linked,
  { branch, from, except = [] }: Work,
): Promise<Result<{ pushed: boolean }>> {
  const diff = await forge.compare(repo, from, branch)
  if (!diff.ok) {
    return diff.code === "TOO_LARGE" ? ok({ pushed: true }) : unknown(diff)
  }
  return ok({ pushed: diff.files.some((file) => !except.includes(file)) })
}

/** For a task, right after the form and how to end with it. */
export const askCallRules = ({ url, key }: AskCall) =>
  [
    `- Send that form to Kaido before you end with needs_person: it checks it at once. Write the JSON, without ${ASK_MARK}, to a file outside the repository, and run:`,
    `  curl -sS -m 30 ${url} -H 'Authorization: Bearer ${key}' -H 'Content-Type: application/json' --data-binary @<file>`,
    `  Put right what it says is wrong and send it again. Once it answers "asked": true, end as above, but leave the form out of the message. If the call cannot be made or keeps failing, keep the form in the message.`,
    "  The key is a secret of this session: never write it anywhere else.",
  ].join("\n")

const TOOLS_OF = "of an MCP server of Kaido"

/**
 * For a task, by the kind of run, where the session gets the tools
 * (`session-tools.ts`). What to call is in the tools themselves.
 */
export const endToolRules = (names: readonly string[]) =>
  [
    `- If you have the tools ${names.join(", ")} ${TOOLS_OF}, end with one of them in place of a last message or a form that these rules ask for: what is wrong comes back at once. key is the key above. Then end your turn with one short sentence.`,
    "  Without them, or if they keep failing, end as these rules say.",
  ].join("\n")

/** Whether a run's session was told of them, for what it is sent later. */
export const toldOfTools = (run: { taskText: string | null }) =>
  run.taskText?.includes(TOOLS_OF) ?? false

const FALLBACK = `Put the form after ${ASK_MARK} at the end of your last message instead.`

/** Whether the form can be read back once it is part of a stored note. */
const survives = (ask: Ask, allowed: AskAction[]) =>
  readSaid(
    readAbandon(
      `${ABANDON_MARK} needs_person\n${ASK_MARK} ${JSON.stringify(ask)}`,
    )?.note ?? null,
    allowed,
  ).ask !== null

const workOf = (id: string) => ({
  id,
  OR: [
    { fixRun: { state: { in: FIX_AT_WORK } } },
    { pullRun: { state: { in: PULL_BUSY } } },
  ],
})

type Refusal = {
  status: 401 | 409 | 429
  code: "UNAUTHORIZED" | "CONFLICT" | "RATE_LIMITED"
  message: string
}
const IDLE: Refusal = {
  status: 409,
  code: "CONFLICT",
  message: "No session of this run is at work.",
}

const TOO_MANY: Refusal = {
  status: 429,
  code: "RATE_LIMITED",
  message: "Too many calls.",
}

/** So many answers in the chat a run may give. */
const ANSWERS_MAX = 50

/**
 * The run a key speaks for, while its session is at work. Counts the call, but
 * for an answer in the chat, which has a limit of its own.
 */
export async function admitCall(
  db: Db,
  key: string | null | undefined,
  { answer = false } = {},
): Promise<
  { row: AskKey & { fixRun: FixRun | null; pullRun: PullRun | null } } | Refusal
> {
  const row = key?.startsWith(ASK_KEY_PREFIX)
    ? await db.askKey.findUnique({
        where: { keyHash: hashToken(key) },
        include: { fixRun: true, pullRun: true },
      })
    : null
  if (!row) {
    return {
      status: 401,
      code: "UNAUTHORIZED",
      message: "That key is not valid, or its run has ended.",
    }
  }
  if ((await db.askKey.count({ where: workOf(row.id) })) === 0) return IDLE
  if (answer) {
    const given = await db.message.count({
      where: row.fixRunId
        ? { fixRunId: row.fixRunId }
        : { pullRunId: row.pullRunId },
    })
    return given < ANSWERS_MAX ? { row } : TOO_MANY
  }
  // Counted in the database: a restart gives no new ones.
  const counted = await db.askKey.updateMany({
    where: { id: row.id, calls: { lt: ASK_CALLS_MAX } },
    data: { calls: { increment: 1 } },
  })
  return counted.count === 0 ? TOO_MANY : { row }
}

/** Keeps what it sent, in place of anything before. Null: it is kept. */
export async function keepCall(
  db: Db,
  id: string,
  { ask, said }: { ask: Ask | null; said: string | null },
): Promise<Refusal | null> {
  // The run may have ended or stopped meanwhile.
  const { count } = await db.askKey.updateMany({
    where: workOf(id),
    data: { asked: ask ?? Prisma.DbNull, said, askedAt: new Date() },
  })
  return count === 0 ? IDLE : null
}

const refusal = ({ status, code, message }: Refusal) =>
  problemResponse(
    status,
    code,
    status === 409 ? message : `${message} ${FALLBACK}`,
    status === 401 ? { headers: { "www-authenticate": "Bearer" } } : {},
  )

export async function handleAsk(db: Db, request: Request): Promise<Response> {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const refused = limited(`ask:ip:${ip}`, IP_LIMIT)
  if (refused) return refused

  const admitted = await admitCall(
    db,
    bearerToken(request.headers.get("authorization")),
  )
  if (!("row" in admitted)) return refusal(admitted)
  const { row } = admitted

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
  const stopped = await keepCall(db, row.id, { ask, said: null })
  if (stopped) return refusal(stopped)
  return Response.json({
    asked: true,
    next: `Now end your turn with ${ABANDON_MARK} needs_person and what you checked and found, without the form.`,
  })
}

/**
 * The poll with what the session said by a tool as its last message, before
 * anything is taken out of that. Words of its own that are an end Kaido knows
 * are newer and count instead, and so does a message it was sent after its call
 * (`toldAt`). A question goes when it `pushed` more after it, as in
 * `withAsked`. Fails only where `pushed` does.
 */
export async function withSaid<Poll extends FixerPoll>(
  poll: Poll,
  asked: Asked | null,
  {
    isEnd,
    pushed,
    toldAt = null,
  }: {
    isEnd: (text: string) => boolean
    pushed: () => Promise<Result<{ pushed: boolean }>>
    toldAt?: Date | null
  },
): Promise<Result<{ poll: Poll }>> {
  const asIs = ok({ poll })
  if (!asked?.said || poll.state === "blocked") return asIs
  if (toldAt && asked.at && toldAt > asked.at) return asIs
  const message = poll.lastMessage?.text ?? ""
  const own = readFindings(message)
  const text = own.text?.trim() ?? ""
  if (isEnd(text) || splitForm(text)) return asIs
  if (poll.state === "working") {
    // Only words from after the call can be its last (`readQuiet`).
    const at = Date.parse(poll.lastMessage?.at ?? "")
    if (!asked.at || !(at > asked.at.getTime())) return asIs
  } else {
    // Stopped by the usage limit, it goes on later.
    if (saysLimit(text)) return asIs
    if (asked.ask) {
      const more = await pushed()
      if (!more.ok) return more
      if (more.pushed) return asIs
    }
  }
  // A problem it told of in its own words stays told.
  const told = own.told.length > 0 ? message.slice(own.text!.length).trim() : ""
  return ok({
    poll: {
      ...poll,
      lastMessage: {
        ...poll.lastMessage,
        text: [asked.said, told].filter(Boolean).join("\n"),
      },
    },
  })
}

const NEEDS_PERSON = /^KAIDO-ABANDON: needs_person[ \t]*$/

/**
 * What the session said, with the form it sent by a call in its last message,
 * as if it had written it there. A whole form in the message is newer and
 * counts instead. Where it ended in another way that Kaido knows, or `pushed`
 * more work after it asked, it no longer asks. `completing`: it was only to
 * send the form again. Fails only where `pushed` does.
 */
export async function withAsked<Poll extends FixerPoll>(
  poll: Poll,
  asked: Asked | null,
  {
    allowed,
    isEnd,
    completing = false,
    pushed,
  }: {
    allowed: AskAction[]
    isEnd: (text: string) => boolean
    completing?: boolean
    pushed: () => Promise<Result<{ pushed: boolean }>>
  },
): Promise<Result<{ poll: Poll }>> {
  const asIs = ok({ poll })
  if (!asked?.ask) return asIs
  const text = poll.lastMessage?.text.trim() ?? ""
  const [first = "", ...rest] = text.split(/\r\n?|\n/)
  const asks = NEEDS_PERSON.test(first)
  if (!asks) {
    // The newest words of one at work need not be its last.
    if (poll.state === "working" && !completing) return asIs
    if (isEnd(text)) return asIs
    // Stopped by the usage limit, it goes on later.
    if (saysLimit(text)) return asIs
  }
  const body = asks ? rest.join("\n").trim() : text
  const own = readSaid(body, allowed).ask
  if (asks && own) return asIs
  const ended = poll.state === "turn_ended" || poll.state === "gone"
  if (!asks && !own && !completing && ended) {
    const more = await pushed()
    if (!more.ok) return more
    if (more.pushed) return asIs
  }
  const said = [
    ...(asks || !completing ? [`${ABANDON_MARK} needs_person`] : []),
    splitForm(body)?.rest ?? body,
    `${ASK_MARK} ${JSON.stringify(own ?? asked.ask)}`,
  ]
  return ok({
    poll: {
      ...poll,
      lastMessage: {
        ...poll.lastMessage,
        text: said.filter(Boolean).join("\n"),
      },
    },
  })
}
