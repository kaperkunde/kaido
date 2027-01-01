import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Fixer } from "@/lib/core/contracts/fixer"
import { overrides } from "@/lib/core/overrides"
import { secretBox } from "@/lib/core/security/secrets"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import type { FixerConnection } from "@/lib/generated/prisma/client"
import { FIXERS } from "@/lib/strings/fixers"

import { claudeSessionsFixer } from "./claude-sessions"
import { reach } from "./reach"

/**
 * The session providers the fixer works with: the one from the environment,
 * and those an admin connected in the settings. Each is one FixerConnection
 * row, with a pause of its own (`usage.ts`). A run keeps the id of the one its
 * session is on, and everything about that session goes there.
 */

/** The row of the one from the environment. */
export const INSTALL = "install"

/** The provider a run's session is on. */
export type OnFixer = { fixerId: string | null }
export const fixerIdOf = (run: OnFixer): string => run.fixerId ?? INSTALL

/** Kept, so what a provider can do is not asked again with every call. */
const made = new Map<string, { url: string; token: string; fixer: Fixer }>()

function fixerAt(id: string, url: string, token: string): Fixer {
  const before = made.get(id)
  if (before?.url === url && before.token === token) return before.fixer
  // The one from the environment is whoever runs the server's own choice.
  const fixer = claudeSessionsFixer({
    url,
    token,
    ...(id === INSTALL ? {} : { fetch: reach }),
  })
  made.set(id, { url, token, fixer })
  return fixer
}

type No = Extract<Result, { ok: false }>

/** One that does nothing but say why. */
function without(status: Fixer["status"], why: () => No) {
  const no = async () => why()
  return {
    status,
    usage: no,
    loginStart: no,
    loginFinish: no,
    start: no,
    poll: no,
    send: no,
    decline: no,
    stop: no,
    archive: no,
    unarchive: no,
    makeEnvironment: no,
  } satisfies Fixer
}

const notConfigured = (): No => fail("UNAVAILABLE", FIXERS.notConfigured)
const UNCONFIGURED = without(async () => notConfigured(), notConfigured)
/** Its sessions are lost: whoever asks for one starts a new one elsewhere. */
const GONE = without(
  async () => ok({ signedIn: true }),
  (): No => fail("NOT_FOUND", FIXERS.gone),
)
const unreadable = (): No => fail("UNAVAILABLE", FIXERS.unreadable)
const UNREADABLE = without(async () => unreadable(), unreadable)

function installFixer(): Fixer | null {
  if (overrides.fixer) return overrides.fixer
  const { KAIDO_FIXER_MCP_URL: url, KAIDO_FIXER_MCP_TOKEN: token } = env()
  return url && token ? fixerAt(INSTALL, url, token) : null
}

export function fixerOfRow(
  row: Pick<FixerConnection, "id" | "url" | "tokenBox">,
): Fixer {
  if (row.id === INSTALL) return installFixer() ?? UNCONFIGURED
  const fake = overrides.fixers?.[row.id]
  if (fake) return fake
  if (!row.url || !row.tokenBox) return GONE
  const token = openToken(row.id, row.tokenBox)
  return token ? fixerAt(row.id, row.url, token) : UNREADABLE
}

function openToken(id: string, sealed: string): string | null {
  try {
    return secretBox(`fixer:${id}`).open(sealed)
  } catch {
    return null
  }
}

export async function fixerById(db: Db, id: string): Promise<Fixer> {
  if (id === INSTALL) return installFixer() ?? UNCONFIGURED
  const row = await db.fixerConnection.findUnique({ where: { id } })
  return row ? fixerOfRow(row) : GONE
}

/** The one a run's session is on. */
export const fixerOf = (db: Db, run: OnFixer): Promise<Fixer> =>
  fixerById(db, fixerIdOf(run))

/** As the row is before anything was stored of it. */
const NEVER_SEEN: FixerConnection = {
  id: INSTALL,
  url: null,
  tokenBox: null,
  name: null,
  position: 0,
  enabled: true,
  privateRepos: true,
  uncapped: true,
  maxPercent: 90,
  signsIn: true,
  usage: null,
  environments: null,
  signedIn: false,
  detail: null,
  checkedAt: null,
  loginUrl: null,
  loginExpiresAt: null,
  pausedAt: null,
  pausedBy: null,
  limitedAt: null,
  limitResetsAt: null,
  limitPercent: null,
  limitTriedAt: null,
  nextStartAt: null,
  updatedAt: new Date(0),
}

/** All of them, in their order. */
export async function fixerRows(db: Db): Promise<FixerConnection[]> {
  const rows = await db.fixerConnection.findMany({
    orderBy: [{ position: "asc" }, { id: "asc" }],
  })
  const others = rows.filter((row) => row.id !== INSTALL)
  if (!installFixer()) return others
  return rows.length > others.length ? rows : [NEVER_SEEN, ...others]
}

/** Whether there is a fixer to talk to at all. */
export const fixerConfigured = async (db: Db): Promise<boolean> =>
  (await fixerRows(db)).length > 0

export const fixerName = (row: Pick<FixerConnection, "id" | "name">): string =>
  row.name ?? (row.id === INSTALL ? FIXERS.install : FIXERS.unnamed)
