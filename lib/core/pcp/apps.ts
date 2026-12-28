import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"
import { pcpErrors } from "@/lib/strings/pcp"

import { cancelCalls } from "./open"

/** Whether the fixers of an app may ask for tools, and which run unasked. */

export type AppTools = { enabled: boolean; allowedTools: string[] }
type Of = { orgId: string; slug: string }

const find = (db: Db, { orgId, slug }: Of) =>
  db.app.findUnique({ where: { orgId_slug: { orgId, slug } } })

export async function appTools(db: Db, of: Of): Promise<Result<AppTools>> {
  const app = await find(db, of)
  return app
    ? ok({ enabled: app.fixerTools, allowedTools: app.allowedTools })
    : fail("NOT_FOUND", pcpErrors.noApp)
}

/** A person lets an app's fixers ask. Only from a browser. */
export async function turnToolsOn(db: Db, of: Of): Promise<Result<AppTools>> {
  const app = await find(db, of)
  if (!app) return fail("NOT_FOUND", pcpErrors.noApp)
  await db.app.update({ where: { id: app.id }, data: { fixerTools: true } })
  return appTools(db, of)
}

/** Less than before: off, or a tool that has to be asked for again. */
export async function restrictTools(
  db: Db,
  { off, remove, ...of }: Of & { off?: boolean; remove?: string },
  now: Date,
): Promise<Result<AppTools>> {
  const app = await find(db, of)
  if (!app) return fail("NOT_FOUND", pcpErrors.noApp)
  await db.$transaction(async (tx) => {
    if (remove !== undefined) {
      await tx.$executeRaw`UPDATE "App" SET "allowedTools" = array_remove("allowedTools", ${remove}) WHERE "id" = ${app.id}`
    }
    if (off) {
      await tx.app.update({
        where: { id: app.id },
        data: { fixerTools: false },
      })
      await cancelCalls(tx, { fixRun: { issue: { appId: app.id } } }, now)
    }
  })
  return appTools(db, of)
}
