"use server"

import { guarded, type ActionState } from "@kaperkunde/next-kit"
import { revalidatePath } from "next/cache"

import * as access from "@/lib/core/actions/access"
import { decideAccess } from "@/lib/core/fix/access"
import { ACCESS_MAX } from "@/lib/core/fix/access-limits"
import { kickJobs } from "@/lib/core/runner"
import { getDb } from "@/lib/db"
import { callAction } from "@/lib/server/action"
import { fromBrowser } from "@/lib/server/browser"

export const listAccessRequestsAction = callAction(access.listAccessRequests)
export const declineAccessAction = callAction(access.declineAccess)

/**
 * Gives a fixer what it asks for. As in `lib/actions/pcp.ts`, only a signed-in
 * admin's browser may: it is left out of the action registry on purpose.
 */
export async function allowAccessAction(input: {
  ids: string[]
}): Promise<ActionState<{ ids: string[] }>> {
  return guarded<{ ids: string[] }>(async () => {
    const from = await fromBrowser()
    if (!from.ok) return from
    const { admin, org } = from
    const ids = (Array.isArray(input.ids) ? input.ids : [])
      .slice(0, ACCESS_MAX)
      .map(String)
    const result = await decideAccess(
      getDb(),
      {
        orgId: org.id,
        ids,
        yes: true,
        by: { userId: admin.id, name: admin.name },
      },
      new Date(),
    )
    if (result.ok) kickJobs(getDb())
    revalidatePath("/", "layout")
    return result
  })
}
