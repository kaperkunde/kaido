import type { Db } from "@/lib/db"

/** A fix run ended (merged, a PR for a person, failed, cancelled). */
export async function fixRunSettled(_db: Db, _fixRunId: string): Promise<void> {
  // TODO(seam:review): close the issue or reopen it, and tell the watchers.
}
