import { LIVE } from "@/lib/core/apps/live"
import { fixerStatus } from "@/lib/core/fix/connection"
import { KAIDO_APP_SLUG } from "@/lib/core/trust/kaido"
import type { Db } from "@/lib/db"

/**
 * How far the first-run wizard got, read from the data itself, so it can be
 * left at any step and resumed.
 */

export const SETUP_STEPS = [
  "organization",
  "app",
  "repository",
  "credentials",
  "fixing",
  "testReport",
] as const

export type SetupStep = (typeof SETUP_STEPS)[number]

export async function setupProgress(
  db: Db,
  orgId: string | null,
  appSlug?: string,
) {
  const app = orgId
    ? await db.app.findFirst({
        where: {
          ...LIVE,
          orgId,
          ...(appSlug
            ? { slug: appSlug }
            : // Kaido, made by a report about it, is not the app to set up.
              {
                NOT: {
                  slug: KAIDO_APP_SLUG,
                  apiKeys: { none: {} },
                  reports: { some: { channel: "admin" as const } },
                },
              }),
        },
        orderBy: { createdAt: "asc" },
        include: {
          repos: { select: { repo: { select: { fixingEnabled: true } } } },
          _count: {
            select: { apiKeys: { where: { revokedAt: null } }, reports: true },
          },
        },
      })
    : null
  const repository = (app?.repos.length ?? 0) > 0
  const testReport = (app?._count.reports ?? 0) > 0
  const on = app?.repos.some(({ repo }) => repo.fixingEnabled) ?? false
  // Asked only where it matters: it reaches the fixer's service.
  const status =
    repository && !(on && testReport)
      ? await fixerStatus(db, new Date(), 0)
      : null
  const done: Record<SetupStep, boolean> = {
    organization: orgId !== null,
    app: app !== null,
    repository,
    credentials: (app?._count.apiKeys ?? 0) > 0,
    // It is on from the start, so the step is about who does the fixing.
    fixing: on && (status === null || status.state === "ready"),
    testReport,
  }
  const next = SETUP_STEPS.findIndex((step) => !done[step])
  return {
    app: app ? { slug: app.slug, name: app.name } : null,
    done,
    /** 1 to 6; null when every step is done. */
    nextStep: next === -1 ? null : next + 1,
    fixerSignedIn: status ? status.state === "ready" : null,
  }
}
