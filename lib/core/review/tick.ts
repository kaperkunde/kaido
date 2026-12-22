import type { Db } from "@/lib/db"

/** Once a minute: start the AI issue reviewer where its schedule is due. */
export async function tick(_db: Db, _now: Date): Promise<string> {
  // TODO(seam:review)
  return "idle"
}
