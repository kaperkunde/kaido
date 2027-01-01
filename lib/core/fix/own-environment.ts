import { createHash } from "node:crypto"

import { environmentSpec } from "@kaperkunde/agent-sessions"
import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import { absolute } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { FixerConnection } from "@/lib/generated/prisma/client"
import { FIXERS } from "@/lib/strings/fixers"

import { environmentAt, environmentsOf } from "./choose"
import { fixerById, fixerRows, INSTALL } from "./fixer"
import { cutOffs, type CutOff } from "./session-reach"

/**
 * An environment that Kaido has a provider make for its repositories, whose
 * network allows Kaido's own host beside what the provider always allows. It
 * widens what sessions reach, so it takes an admin who saw the host and the
 * repositories (`makeFixerEnvironmentAction`). Without one, sessions that are
 * cut off go on asking in their messages (`message-call.ts`).
 */

/** What an admin is shown before they say yes. */
export type EnvironmentOffer = {
  /** The one host that is added. */
  host: string
  repos: {
    id: string
    name: string
    /** The one it has now, whose sessions do not reach Kaido. */
    replaces: string | null
  }[]
  /** How many more need one of their own after this. */
  later: number
}

/** As it is stored of a provider that makes environments (`FixerStatus`). */
const makes = z.object({ repos: z.number().nullable() })

/** Kaido's host, where a cloud session can reach it and an allowlist name it. */
function ownHost(): string | null {
  try {
    const { protocol, port, hostname } = new URL(absolute("/"))
    if (protocol !== "https:" || port) return null
    environmentSpec({ name: "Kaido", allowedHosts: [hostname] })
    return hostname
  } catch {
    return null
  }
}

const candidates = (db: Db) =>
  db.repo.findMany({
    where: { fixingEnabled: true, connection: { provider: "github" } },
    select: {
      id: true,
      fullName: true,
      private: true,
      baseBranch: true,
      fixerEnvironmentId: true,
      fixerEnvironments: true,
      pullRequestSnapshot: { select: { mainBranch: true } },
    },
    orderBy: [{ fullName: "asc" }, { id: "asc" }],
  })
type Candidate = Awaited<ReturnType<typeof candidates>>[number]

/** A checkout is on the default branch: a fix that starts elsewhere needs its own. */
function onDefault(repo: Candidate, environment: string | null): boolean {
  const main = repo.pullRequestSnapshot?.mainBranch
  // Not known: the provider's default environment is on it as well.
  return main ? main === repo.baseBranch : environment === null
}

function offerOf(
  row: FixerConnection,
  host: string,
  repos: Candidate[],
  cutOff: CutOff[],
): EnvironmentOffer | null {
  const can = makes.safeParse(row.environments).data
  if (!can || !row.signedIn) return null
  const bound = can.repos !== null
  const wanting = repos.flatMap((repo) => {
    const replaces = environmentAt(repo, row.id)
    // One that an admin chose stays, unless it is known not to do.
    const wants =
      replaces === null ||
      cutOff.some(({ environment }) => environment === replaces)
    // Its name would go there. Not known counts as private.
    const may = row.privateRepos || repo.private === false
    return wants && may && (!bound || onDefault(repo, replaces))
      ? [{ id: repo.id, name: repo.fullName, replaces }]
      : []
  })
  const taken: EnvironmentOffer["repos"] = []
  // Each is checked out under its own name, so no two may share one.
  const folders = new Set<string>()
  for (const repo of wanting) {
    const folder = repo.name.toLowerCase().split("/").at(-1)!
    if (bound && (taken.length >= can.repos! || folders.has(folder))) continue
    folders.add(folder)
    taken.push(repo)
  }
  return taken.length > 0
    ? { host, repos: taken, later: wanting.length - taken.length }
    : null
}

/** By provider, where it can make one and a repository is without. */
export async function environmentOffers(
  db: Db,
  rows: FixerConnection[],
  cut: Map<string, CutOff[]>,
): Promise<Map<string, EnvironmentOffer>> {
  const offers = new Map<string, EnvironmentOffer>()
  const host = ownHost()
  if (!host || !rows.some((row) => makes.safeParse(row.environments).success)) {
    return offers
  }
  const repos = await candidates(db)
  for (const row of rows) {
    const offer = offerOf(row, host, repos, cut.get(row.id) ?? [])
    if (offer) offers.set(row.id, offer)
  }
  return offers
}

/**
 * The same for the same, so that asking again after a lost answer goes on with
 * the one that was begun. A provider never changes one that is there, so
 * other repositories need another name.
 */
function nameOf(host: string, repos: string[]): string {
  const of = JSON.stringify([host, repos.map((one) => one.toLowerCase())])
  const mark = createHash("sha256").update(of).digest("hex").slice(0, 8)
  return `Kaido ${host.slice(0, 80)} ${mark}`
}

/** An admin approved exactly this host for exactly these repositories. */
export async function makeOwnEnvironment(
  db: Db,
  approved: { provider: string; host: string; repos: string[] },
  now: Date,
): Promise<Result<{ environment: string; repos: number; note: string }>> {
  const words = FIXERS.environment
  const { provider } = approved
  const row = (await fixerRows(db)).find(({ id }) => id === provider)
  if (!row) return fail("NOT_FOUND", FIXERS.notThere)
  const offers = await environmentOffers(db, [row], await cutOffs(db, now))
  const offer = offers.get(provider)
  const same =
    offer?.host === approved.host &&
    offer.repos.length === approved.repos.length &&
    offer.repos.every(({ id }) => approved.repos.includes(id))
  if (!same) return fail("CONFLICT", words.changed)

  const bound = makes.parse(row.environments).repos !== null
  const names = bound ? offer.repos.map(({ name }) => name) : []
  const made = await (
    await fixerById(db, provider)
  ).makeEnvironment({
    name: nameOf(offer.host, names),
    host: offer.host,
    ...(bound ? { repos: names } : {}),
  })
  if (!made.ok) {
    return made.code === "UNAVAILABLE"
      ? fail("UNAVAILABLE", words.noAnswer)
      : made
  }
  const { id: environment, note } = made
  if (offer.repos.every(({ replaces }) => replaces === environment)) {
    return fail("CONFLICT", words.sameAgain(environment))
  }

  const repos = await db.$transaction(async (tx) => {
    let count = 0
    for (const { id, replaces } of offer.repos) {
      const repo = await tx.repo.findUnique({ where: { id } })
      // Making one takes a while: what somebody set since then stays.
      if (!repo || environmentAt(repo, provider) !== replaces) continue
      await tx.repo.update({
        where: { id },
        data:
          provider === INSTALL
            ? { fixerEnvironmentId: environment }
            : {
                fixerEnvironments: {
                  ...environmentsOf(repo.fixerEnvironments),
                  [provider]: environment,
                },
              },
      })
      count++
    }
    return count
  })
  return ok({ environment, repos, note })
}
