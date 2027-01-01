import {
  bearerToken,
  clientIpFromHeaders,
  type RateLimit,
} from "@kaperkunde/security"

import { hashIp, limited, problemResponse } from "@/lib/core/intake/api"
import { PULL_BUSY } from "@/lib/core/pulls/store"
import {
  ASK_KEY_PREFIX,
  CODE_PREFIX,
  hashToken,
  newToken,
} from "@/lib/core/security/tokens"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"

import {
  mayReach,
  mayReachAgain,
  noteReached,
  type Place,
} from "./session-reach"
import { LISTENING } from "./states"
import { CALL_MARK } from "./waits"

/**
 * `POST /api/v1/key`: how a session gets the key of its run. A session's
 * conversation is kept, so no key is in it: a task has a code that works once
 * and soon ends, and the session puts what it gets for that straight into a
 * file.
 *
 * A tool of `/mcp/session` takes its arguments from the conversation. So with
 * its key the session gets a code for one such call.
 */

export type Of = { fixRunId: string } | { pullRunId: string }

/** `file` is where the session keeps its key, as a header for curl. */
export type KeyCall = { url: string; file: string; code: string }

/** From the start or the message, so also while its environment is set up. */
const CODE_MS = 30 * 60_000
/** For guessing codes. Sessions may share an address. */
const IP_LIMIT: RateLimit = { max: 120, windowMs: 60_000 }

/** The key's row, while a session of its run is at work. */
export const atWork = (id: string) => ({
  id,
  OR: [
    { fixRun: { state: { in: ["starting" as const, ...LISTENING] } } },
    { pullRun: { state: { in: PULL_BUSY } } },
  ],
})

/** Its address, or null where a session cannot reach it or not safely. */
function keyUrl(): string | null {
  const url = absolute(paths.apiKey())
  return url.startsWith("https://") ? url : null
}

const freshCode = () => {
  const { token, hash } = newToken(CODE_PREFIX)
  return {
    code: token,
    data: { codeHash: hash, codeUntil: new Date(Date.now() + CODE_MS) },
  }
}

const fileOf = (id: string) => `/tmp/kaido-${id}`

/**
 * For the run's next session, at this place. What the one before had stops
 * working. Null too where sessions are known not to get it.
 */
export async function newKeyCall(
  db: Db,
  of: Of,
  at: Place,
  now: Date,
): Promise<KeyCall | null> {
  await db.askKey.deleteMany({ where: of })
  const url = keyUrl()
  if (!url || !(await mayReach(db, at, now))) return null
  const { code, data } = freshCode()
  const { id } = await db.askKey.create({ data: { ...of, ...data } })
  return { url, file: fileOf(id), code }
}

/**
 * For a session that is sent on: its machine, and the file with it, may be
 * gone. The key it has works until it gets the next one.
 */
export async function nextKeyCall(
  db: Db,
  of: Of,
  now: Date,
): Promise<KeyCall | null> {
  const url = keyUrl()
  const row = url && (await db.askKey.findFirst({ where: of }))
  if (!row || !(await mayReachAgain(db, of, now))) return null
  const { code, data } = freshCode()
  await db.askKey.update({ where: { id: row.id }, data })
  return { url, file: fileOf(row.id), code }
}

/** The row a code is for. The code is used up by it. */
export async function spendCode(db: Db, code: string): Promise<string | null> {
  const codeHash = hashToken(code)
  const row = await db.askKey.findUnique({
    where: { codeHash },
    select: { id: true },
  })
  if (!row) return null
  // Of two at once, one gets it.
  const { count } = await db.askKey.updateMany({
    where: { id: row.id, codeHash, codeUntil: { gt: new Date() } },
    data: { codeHash: null, codeUntil: null },
  })
  return count > 0 ? row.id : null
}

/** A failure leaves the file as it was (`-f`). */
const getKey = ({ url, file, code }: KeyCall) =>
  `(umask 077; curl -fsS -m 30 -X POST ${url} -H 'Authorization: Bearer ${code}' -o ${file})`

/** For a task, before the first rule that uses the key. */
export const keyRules = (call: KeyCall) =>
  [
    "- Before you do anything else, get the key that calls to Kaido need:",
    `  ${getKey(call)}`,
    `  This works once, and only in the first ${CODE_MS / 60_000} minutes. The key is a secret: never print that file, copy it or write the key anywhere, only name the file. Without it, do what a rule says for a call that fails.`,
    `  To send something to an address of Kaido, write the JSON to a file outside the repository: ${sendTo("<address>", call.file)}`,
  ].join("\n")

/** The same where what needs the key is looked up (`topics.ts`). */
export const briefKeyRules = (call: KeyCall) =>
  [
    "- First of all, get your key for calls to Kaido:",
    `  ${getKey(call)}`,
    `  This works once, in the first ${CODE_MS / 60_000} minutes. The key is a secret: never print or copy that file, or write the key anywhere. If that fails, ask in a message: end your turn with just ${CALL_MARK} and, below it, {"topic": "messages"}. Kaido answers.`,
  ].join("\n")

/** For the topics on calls: they are the same for every run. */
export const sendRule = () =>
  `  To send something to an address of Kaido, write the JSON to a file outside the repository: ${sendTo("<address>", "<the file with your key, as your task names it>")}`

/** A call that a rule asks for, with the key that is in `file`. */
const sendTo = (url: string, file: string) =>
  `curl -sS -m 150 ${url} -H @${file} -H 'Content-Type: application/json' --data-binary @<file>`

/** For a message to a session that is sent on. */
export const keyAgain = (call: KeyCall) =>
  [
    "Get a new key for your calls to Kaido before you go on. The one you had may be gone:",
    getKey(call),
    `This works once, and only in the next ${CODE_MS / 60_000} minutes. Give curl the file with -H @${call.file} in place of any key you were given before, and never print it.`,
  ].join("\n")

/** For a task: what a tool takes as its key. */
export const toolCodeRule = ({ url, file }: KeyCall) =>
  `key is a code for one call: get a new one each time with  curl -fsS -m 30 -X POST ${url} -H @${file}  and never give the key itself.`

const said = (text: string) =>
  new Response(`${text}\n`, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  })

const refused = () =>
  problemResponse(
    401,
    "UNAUTHORIZED",
    "That is not valid, was used before, or its run has ended.",
    { headers: { "www-authenticate": "Bearer" } },
  )

/** A code gives the key, and the key gives a code for one tool call. */
export async function handleKey(db: Db, request: Request): Promise<Response> {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const many = limited(`key:ip:${ip}`, IP_LIMIT)
  if (many) return many

  const given = bearerToken(request.headers.get("authorization"))
  if (given?.startsWith(CODE_PREFIX)) {
    const id = await spendCode(db, given)
    if (!id) return refused()
    const { token, hash } = newToken(ASK_KEY_PREFIX)
    const { count } = await db.askKey.updateMany({
      where: atWork(id),
      data: { keyHash: hash },
    })
    if (count === 0) return refused()
    await noteReached(db, id)
    return said(`Authorization: Bearer ${token}`)
  }
  if (given?.startsWith(ASK_KEY_PREFIX)) {
    const row = await db.askKey.findUnique({
      where: { keyHash: hashToken(given) },
      select: { id: true },
    })
    if (!row) return refused()
    const { code, data } = freshCode()
    const { count } = await db.askKey.updateMany({
      where: atWork(row.id),
      data,
    })
    return count > 0 ? said(code) : refused()
  }
  return refused()
}
