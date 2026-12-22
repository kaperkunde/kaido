import { sendDue } from "@/lib/core/notify/send"
import type { Db } from "@/lib/db"

/** Once a minute: send what is due in the outbox. */
export async function tick(db: Db, now: Date): Promise<string> {
  const { sent, failed } = await sendDue(db, now)
  return sent + failed === 0 ? "idle" : `${sent} sent, ${failed} failed`
}
