import { randomUUID } from "node:crypto"
import { isIP } from "node:net"

import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import { PULL_ACTIVE } from "@/lib/core/pulls/store"
import { secretBox } from "@/lib/core/security/secrets"
import { TRIAGE_BUSY } from "@/lib/core/review/session-queue"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import type { FixerChoice } from "@/lib/generated/prisma/enums"
import { FIXERS } from "@/lib/strings/fixers"

import {
  claudeSessionsFixer,
  type ClaudeSessionsOptions,
} from "./claude-sessions"
import { answers, look, saveFixer } from "./connection"
import { SETTINGS_ID } from "./findings"
import { fixerRows, INSTALL } from "./fixer"
import { mayConnect, reach } from "./reach"
import { tryReach } from "./session-reach"
import { UNFINISHED_STATES } from "./states"
import { fixerChoice, lookAgain, wakeAll } from "./usage"

/** What an admin sets about the fixer's session providers. */

const PRIVATE_V4 =
  /^(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/

/** A host that only a network of one's own reaches. */
function isInternal(host: string): boolean {
  if (host.startsWith("[")) return /^\[(?:::1\]|f[cd])/i.test(host)
  if (isIP(host)) return PRIVATE_V4.test(host)
  return !host.includes(".") || /\.(?:local|internal|lan|localhost)$/.test(host)
}

/** The token goes with every call, so in the clear only inside a network. */
export function providerUrl(value: string): string | null {
  try {
    const url = new URL(value.trim())
    if (url.username || url.password || url.search || url.hash) return null
    if (!mayConnect(url.hostname)) return null
    const safe =
      url.protocol === "https:" ||
      (url.protocol === "http:" && isInternal(url.hostname))
    return safe ? url.href.replace(/\/+$/, "") : null
  } catch {
    return null
  }
}

/** The one from the environment is set up on the server, not here. */
export function isInstallUrl(url: string): boolean {
  const own = env().KAIDO_FIXER_MCP_URL
  return Boolean(own) && providerUrl(own!) === url
}

/** Why one could not be connected. */
export const connectProblem = z.enum([
  "unreachable",
  "token_refused",
  "not_a_provider",
])
export type ConnectProblem = z.infer<typeof connectProblem>
export const problemOf = (value: string | null): ConnectProblem | null =>
  connectProblem.safeParse(value).data ?? null

/** From the HTTP answers there were: none, or only a proxy's, is no server. */
function whyNot(statuses: number[]): ConnectProblem {
  if (statuses.some((status) => status === 401 || status === 403)) {
    return "token_refused"
  }
  return statuses.every((status) => status >= 502 && status <= 504)
    ? "unreachable"
    : "not_a_provider"
}

/**
 * Connects one that answers, as the last in the order. It gets nothing private
 * and, where it shows no limit, no work at all until an admin says so. The
 * same address again only takes the new token. A proposal of that address ends,
 * or keeps why it did not work. `enabled` false: a new one is connected, but no
 * run starts there yet.
 */
export async function connectFixer(
  db: Db,
  input: { url: string; token: string; enabled?: boolean },
  now: Date,
  /** Tests: answer requests in process. */
  options: Pick<ClaudeSessionsOptions, "fetch"> = {},
): Promise<Result<{ id: string; name: string }>> {
  const url = providerUrl(input.url)
  if (!url) return fail("INVALID", FIXERS.badUrl, { field: "url" })
  if (isInstallUrl(url)) {
    return fail("CONFLICT", FIXERS.alreadyInstall, { field: "url" })
  }
  const send = options.fetch ?? reach
  const statuses: number[] = []
  const watched: typeof fetch = async (...args) => {
    const response = await send(...args)
    statuses.push(response.status)
    return response
  }
  const seen = await look(
    claudeSessionsFixer({ url, token: input.token, fetch: watched }),
    now,
  )
  if (!answers(seen)) {
    const problem = whyNot(statuses)
    await db.fixerProposal.updateMany({ where: { url }, data: { problem } })
    return fail("UNAVAILABLE", FIXERS.problems[problem], {
      field: problem === "token_refused" ? "token" : "url",
    })
  }
  const rows = await fixerRows(db)
  const before = await db.fixerConnection.findFirst({ where: { url } })
  const id = before?.id ?? randomUUID()
  const tokenBox = secretBox(`fixer:${id}`).seal(input.token)
  const row = before
    ? await db.fixerConnection.update({
        where: { id },
        data: { ...seen, tokenBox },
      })
    : await db.fixerConnection.create({
        data: {
          ...seen,
          id,
          url,
          tokenBox,
          enabled: input.enabled ?? true,
          privateRepos: false,
          uncapped: false,
          position: Math.max(0, ...rows.map((one) => one.position)) + 1,
        },
      })
  await db.fixerProposal.deleteMany({ where: { url } })
  await wakeAll(db)
  return ok({ id, name: row.name ?? FIXERS.unnamed })
}

export async function updateFixer(
  db: Db,
  id: string,
  {
    tryKey,
    ...change
  }: {
    /** Its sessions may reach Kaido by now: the next one tries. */
    tryKey?: boolean
    enabled?: boolean
    privateRepos?: boolean
    uncapped?: boolean
    maxPercent?: number
  },
  now = new Date(),
): Promise<Result<{ provider: string }>> {
  if (!(await fixerRows(db)).some((row) => row.id === id)) {
    return fail("NOT_FOUND", FIXERS.notThere)
  }
  await saveFixer(db, id, change)
  if (tryKey) await tryReach(db, id, now)
  if (change.maxPercent !== undefined) await lookAgain(db, now, id)
  await wakeAll(db)
  return ok({ provider: id })
}

export async function chooseHow(
  db: Db,
  input: { choice?: FixerChoice; order?: string[] },
  now = new Date(),
): Promise<Result<{ choice: FixerChoice }>> {
  const { choice, order } = input
  if (order) {
    const ids = (await fixerRows(db)).map((row) => row.id)
    const same =
      order.length === ids.length && ids.every((id) => order.includes(id))
    if (!same) return fail("INVALID", FIXERS.wholeOrder, { field: "order" })
    for (const [position, id] of order.entries()) {
      await saveFixer(db, id, { position })
    }
  }
  if (choice) {
    await db.installSettings.upsert({
      where: { id: SETTINGS_ID },
      create: { id: SETTINGS_ID, fixerChoice: choice },
      update: { fixerChoice: choice },
    })
    await lookAgain(db, now)
  }
  await wakeAll(db)
  return ok({ choice: await fixerChoice(db) })
}

/** Not while a run has its session there: that would be lost. */
export async function disconnectFixer(
  db: Db,
  id: string,
): Promise<Result<{ provider: string }>> {
  if (id === INSTALL) return fail("CONFLICT", FIXERS.installStays)
  const on = { fixerId: id, sessionId: { not: null } }
  const busy =
    (await db.fixRun.count({
      where: { ...on, state: { in: UNFINISHED_STATES } },
    })) +
    (await db.pullRun.count({
      where: { ...on, state: { in: PULL_ACTIVE } },
    })) +
    (await db.triageSession.count({
      where: { ...on, state: { in: TRIAGE_BUSY } },
    }))
  if (busy > 0) return fail("CONFLICT", FIXERS.inUse(busy))
  const { count } = await db.fixerConnection.deleteMany({ where: { id } })
  await db.sessionReach.deleteMany({ where: { fixerId: id } })
  return count > 0 ? ok({ provider: id }) : fail("NOT_FOUND", FIXERS.notThere)
}
