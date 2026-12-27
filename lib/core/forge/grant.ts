import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"
import type { ForgeConnection } from "@/lib/generated/prisma/client"
import { forgeErrors } from "@/lib/strings/forge"

import { adapterFor } from "./adapters"

/**
 * Whether GitHub lets the App change workflow files, kept with the connection:
 * the screens never ask the forge. GitHub tells the App when an owner accepts a
 * permission; the scheduler and "Check again" ask too.
 */

const MINUTE = 60_000
/** How old it may get while a pull request waits for it, and else. */
const WANTED_MS = 5 * MINUTE
const FRESH_MS = 60 * MINUTE

export function grantIsDue(
  connection: Pick<
    ForgeConnection,
    "provider" | "mayWorkflows" | "grantReadAt"
  >,
  wanted: boolean,
  now: Date,
): boolean {
  if (connection.provider !== "github") return false
  if (!connection.grantReadAt) return true
  const age = now.getTime() - connection.grantReadAt.getTime()
  return age >= (wanted && !connection.mayWorkflows ? WANTED_MS : FRESH_MS)
}

/** Asks anew. Once it is granted, the merges that wait for it go on. */
export async function refreshGrant(
  db: Db,
  connectionId: string,
  now: Date,
): Promise<Result<{ workflows: boolean }>> {
  const connection = await db.forgeConnection.findUnique({
    where: { id: connectionId },
  })
  if (!connection) return fail("NOT_FOUND", forgeErrors.noConnection)
  const adapter = await adapterFor(db, connection)
  const grant = adapter.ok ? await adapter.forge.readGrant() : adapter
  await db.forgeConnection.updateMany({
    where: { id: connectionId },
    data: {
      grantReadAt: now,
      ...(grant.ok
        ? {
            mayWorkflows: grant.workflows,
            appPage: grant.appPage,
            installationPage: grant.installationPage,
          }
        : {}),
    },
  })
  if (!grant.ok) return grant
  if (grant.workflows) {
    // As if not looked at for a while: the next pass takes them first.
    await db.pullRun.updateMany({
      where: {
        repo: { connectionId },
        state: "checking",
        blockedOn: { not: null },
        stuck: { path: ["code"], equals: "permission" },
      },
      data: { updatedAt: new Date(now.getTime() - FRESH_MS) },
    })
  }
  return ok({ workflows: grant.workflows })
}
