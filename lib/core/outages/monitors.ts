import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { findOrgApp } from "@/lib/core/apps/apps"
import { LIVE } from "@/lib/core/apps/live"
import { withLock } from "@/lib/core/forge/lock"
import {
  hashToken,
  newToken,
  OUTAGE_KEY_PREFIX,
} from "@/lib/core/security/tokens"
import type { Db, DbTx } from "@/lib/db"
import type {
  App,
  OutageKey,
  OutageMonitor,
} from "@/lib/generated/prisma/client"
import { outageErrors } from "@/lib/strings/outages"

import type { KumaEvent } from "./kuma"

/** The keys, the monitors that called, and which app each belongs to. */

/** One change to an organization's outages at a time. */
export const withOutages = <T>(orgId: string, run: () => Promise<T>) =>
  withLock(`outages:${orgId}`, run)

/** The key a bearer is, or null. It opens nothing else. */
export async function verifyOutageKey(
  db: Db,
  bearer: string | null | undefined,
  now: Date,
): Promise<OutageKey | null> {
  if (!bearer?.startsWith(OUTAGE_KEY_PREFIX)) return null
  const key = await db.outageKey.findUnique({
    where: { keyHash: hashToken(bearer) },
  })
  if (!key || key.revokedAt) return null
  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > 60_000) {
    await db.outageKey.update({
      where: { id: key.id },
      data: { lastUsedAt: now },
    })
  }
  return key
}

/** Returns the key once; only its hash and first characters are stored. */
export async function createOutageKey(db: Db, orgId: string, label: string) {
  const { token, hash, prefix } = newToken(OUTAGE_KEY_PREFIX)
  const row = await db.outageKey.create({
    data: { orgId, label, keyHash: hash, prefix },
  })
  return { id: row.id, label: row.label, prefix, key: token }
}

export async function revokeOutageKey(
  db: Db,
  orgId: string,
  id: string,
  now: Date,
): Promise<Result> {
  const revoked = await db.outageKey.updateMany({
    where: { id, orgId, revokedAt: null },
    data: { revokedAt: now },
  })
  return revoked.count ? ok() : fail("NOT_FOUND", outageErrors.noKey)
}

const words = (value: string) =>
  ` ${value
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ")} `

/** The one app whose name or slug the monitor's name or host holds. */
export function clearApp(
  apps: Pick<App, "id" | "name" | "slug">[],
  monitor: { name: string; address: string | null },
): string | null {
  const host = (monitor.address ?? "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .split("/")[0]!
  const texts = [words(monitor.name), words(host)]
  const found = apps.filter((app) =>
    [app.name, app.slug]
      .map(words)
      .some((name) => name.trim() && texts.some((text) => text.includes(name))),
  )
  return found.length === 1 ? found[0]!.id : null
}

/** The monitor's row as it is now. Call it inside `withOutages`. */
export async function seenMonitor(
  db: Db,
  key: OutageKey,
  event: KumaEvent,
  now: Date,
): Promise<OutageMonitor> {
  const { externalId, name, kind, address } = event
  const found =
    (await db.outageMonitor.findUnique({
      where: { keyId_externalId: { keyId: key.id, externalId } },
    })) ??
    // A new key for the same Uptime Kuma: its monitors go on as they were.
    (await db.outageMonitor.findFirst({
      where: {
        orgId: key.orgId,
        externalId,
        name,
        key: { revokedAt: { not: null } },
      },
      orderBy: { lastSeenAt: "desc" },
    }))
  const seen = { keyId: key.id, name, kind, address, lastSeenAt: now }
  const guess = found?.appByHand
    ? null
    : clearApp(
        await db.app.findMany({
          where: { ...LIVE, orgId: key.orgId },
          select: { id: true, name: true, slug: true },
        }),
        event,
      )
  if (!found) {
    return db.outageMonitor.create({
      data: {
        ...seen,
        orgId: key.orgId,
        externalId,
        appId: guess,
        createdAt: now,
      },
    })
  }
  return db.outageMonitor.update({
    where: { id: found.id },
    data: { ...seen, ...(guess ? { appId: guess } : {}) },
  })
}

/**
 * The app chosen for an issue holds for its monitor from then on. An issue
 * about several says nothing about each.
 */
export async function rememberApp(
  tx: DbTx,
  issueId: string,
  appId: string,
  byHand: boolean,
): Promise<void> {
  const monitors = await tx.outageMonitor.findMany({
    where: { outages: { some: { issueId } } },
    take: 2,
  })
  const [only, other] = monitors
  if (!only || other || (only.appByHand && !byHand)) return
  await tx.outageMonitor.update({
    where: { id: only.id },
    data: { appId, appByHand: byHand },
  })
}

const monitorInclude = {
  app: { select: { slug: true } },
  outages: {
    orderBy: { startedAt: "desc" },
    take: 1,
    include: { issue: { select: { number: true } } },
  },
} as const

export async function outageSettings(db: Db, orgId: string) {
  const [keys, monitors] = await Promise.all([
    db.outageKey.findMany({
      where: { orgId },
      orderBy: { createdAt: "desc" },
    }),
    db.outageMonitor.findMany({
      where: { orgId },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      include: monitorInclude,
    }),
  ])
  return {
    keys: keys.map((key) => ({
      id: key.id,
      label: key.label,
      prefix: key.prefix,
      createdAt: key.createdAt.toISOString(),
      lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
      revokedAt: key.revokedAt?.toISOString() ?? null,
    })),
    monitors: monitors.map((monitor) => {
      const [last] = monitor.outages
      return {
        id: monitor.id,
        name: monitor.name,
        kind: monitor.kind,
        address: monitor.address,
        app: monitor.app?.slug ?? null,
        ignored: monitor.ignored,
        downSince: last && !last.endedAt ? last.startedAt.toISOString() : null,
        issueNumber: last?.issue?.number ?? null,
        lastSeenAt: monitor.lastSeenAt.toISOString(),
      }
    }),
  }
}

export async function setMonitor(
  db: Db,
  orgId: string,
  input: { id: string; app?: string; ignored?: boolean },
): Promise<Result> {
  const { id, app: slug, ignored } = input
  if (slug === undefined && ignored === undefined) {
    return fail("INVALID", outageErrors.nothing)
  }
  let appId: string | null = null
  if (slug) {
    const found = await findOrgApp(db, orgId, slug)
    if (!found.ok) return found
    appId = found.app.id
  }
  return withOutages(orgId, async () => {
    const { count } = await db.outageMonitor.updateMany({
      where: { id, orgId },
      data: {
        ...(slug === undefined ? {} : { appId, appByHand: appId !== null }),
        ...(ignored === undefined ? {} : { ignored }),
      },
    })
    if (count === 0) return fail("NOT_FOUND", outageErrors.noMonitor)
    // One that has no issue yet gets none.
    if (ignored) {
      await db.outage.deleteMany({ where: { monitorId: id, issueId: null } })
    }
    return ok()
  })
}
