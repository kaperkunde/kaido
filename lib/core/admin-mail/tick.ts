import type { Db } from "@/lib/db"

import { queueDaily } from "./daily"
import { findEvents } from "./find"
import { sendAdminMail } from "./send"

/** Once a minute: what is new for the admins goes to them by mail. */
export async function tick(db: Db, now: Date): Promise<string> {
  await findEvents(db, now)
  await queueDaily(db, now)
  const { sent, failed } = await sendAdminMail(db, now)
  return sent + failed === 0 ? "idle" : `${sent} sent, ${failed} failed`
}
