import type { Db } from "@/lib/db"

/** Once a minute: move fix runs along. */
export async function tick(_db: Db, _now: Date): Promise<string> {
  // TODO(seam:fixer)
  return "idle"
}
