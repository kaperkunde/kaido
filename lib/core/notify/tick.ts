import type { Db } from "@/lib/db"

/** Once a minute: send what is due in the outbox. */
export async function tick(_db: Db, _now: Date): Promise<string> {
  // TODO(seam:review)
  return "idle"
}
