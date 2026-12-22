import type { Db } from "@/lib/db"

/** Once a minute: poll repositories whose webhooks are missing or late. */
export async function tick(_db: Db, _now: Date): Promise<string> {
  // TODO(seam:forge)
  return "idle"
}
