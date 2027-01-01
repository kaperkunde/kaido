import type { Db } from "@/lib/db"

import { cleanBranches } from "./clean"
import { readLeftBranches } from "./left"

/** Once a minute: the branches of fixes that are over, then those left. */
export async function tick(db: Db, now: Date): Promise<string> {
  const deleted = await cleanBranches(db, now)
  const read = await readLeftBranches(db, now)
  return deleted + read === 0 ? "idle" : `deleted ${deleted}, read ${read}`
}
