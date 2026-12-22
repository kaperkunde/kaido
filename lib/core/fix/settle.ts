import { fixRunSettled } from "@/lib/core/review/hooks"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"

import { getFixer } from "./fixer"

/** Archiving is tidiness: a fixer that does not answer changes nothing. */
export async function archiveSession(run: Pick<FixRun, "sessionId">) {
  if (run.sessionId) await getFixer().archive(run.sessionId)
}

/** A run is over: tell the reviewer's side, and put the session away. */
export async function settle(db: Db, run: FixRun): Promise<void> {
  await archiveSession(run)
  try {
    await fixRunSettled(db, run.id)
  } catch (error) {
    console.error(`[fix] settling run ${run.id} failed`, error)
  }
}
