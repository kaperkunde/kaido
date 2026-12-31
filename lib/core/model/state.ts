import { sendMail } from "@/lib/core/mail"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { ModelTrouble } from "@/lib/generated/prisma/client"
import { MODEL } from "@/lib/strings/model"

import { ModelError } from "./failure"

/**
 * How the install's one model does. Every call reports here
 * (lib/core/review/llm.ts), whatever it was for.
 */

const ID = "install"
export const LOOK_MS = 60 * 60_000
/** Trouble that lasts, or the same again, is not mailed again so soon. */
const TELL_AGAIN_MS = 24 * 60 * 60_000
const FAILURES_IN_A_ROW = 3
/** The next call cannot do better, so one is enough. */
export const atOnce = (reason: ModelTrouble) =>
  reason === "budget" || reason === "key"

/** The trouble admins are shown, or null while the model works. */
export async function modelStop(db: Db) {
  const row = await db.modelState.findUnique({ where: { id: ID } })
  return row?.stopped && row.since && row.nextLookAt
    ? {
        reason: row.stopped,
        status: row.reason === row.stopped ? row.status : null,
        since: row.since,
        nextLookAt: row.nextLookAt,
        model: row.model,
      }
    : null
}

/** Until when nobody asks, as there is no budget. Null: ask. */
export async function outOfBudgetUntil(db: Db): Promise<Date | null> {
  const stop = await modelStop(db)
  return stop?.reason === "budget" ? stop.nextLookAt : null
}

/** Takes the look that is due, so that only one call finds out. */
export async function claimLook(db: Db, now: Date): Promise<boolean> {
  const { count } = await db.modelState.updateMany({
    where: { id: ID, stopped: { not: null }, nextLookAt: { lte: now } },
    data: { nextLookAt: new Date(now.getTime() + LOOK_MS) },
  })
  return count === 1
}

/** Without budget no call is made, but for the one that looks. */
export async function mayCall(db: Db, now: Date): Promise<void> {
  const stop = await modelStop(db)
  if (stop?.reason !== "budget" || (await claimLook(db, now))) return
  throw new ModelError("budget")
}

export async function modelWorked(db: Db): Promise<void> {
  await db.modelState.updateMany({
    where: { id: ID, reason: { not: null } },
    data: {
      reason: null,
      status: null,
      failures: 0,
      model: null,
      stopped: null,
      since: null,
      nextLookAt: null,
    },
  })
}

export async function modelFailed(
  db: Db,
  error: ModelError,
  model: string,
  now: Date,
): Promise<void> {
  const { reason, status } = error
  const { row, worked } = await db.$transaction(async (tx) => {
    await tx.modelState.createMany({ data: { id: ID }, skipDuplicates: true })
    // Several calls can fail at once.
    await tx.$queryRaw`SELECT "id" FROM "ModelState" WHERE "id" = ${ID} FOR UPDATE`
    const before = await tx.modelState.findUniqueOrThrow({ where: { id: ID } })
    const failures = before.reason === reason ? before.failures + 1 : 1
    const stops =
      before.stopped !== reason &&
      (atOnce(reason) || failures >= FAILURES_IN_A_ROW)
    const row = await tx.modelState.update({
      where: { id: ID },
      data: {
        reason,
        status,
        failures,
        model,
        ...(stops
          ? {
              stopped: reason,
              since: now,
              nextLookAt: new Date(now.getTime() + LOOK_MS),
            }
          : {}),
      },
    })
    return { row, worked: before.stopped === null }
  })
  if (row.stopped === reason && row.since) {
    await tellAdmins(db, { reason, since: row.since, worked }, now)
  }
}

/**
 * One mail to each admin for one stop, however many calls fail. Where only the
 * reason changed, at most one a day. `worked`: it did not count as stopped
 * before this failure.
 */
async function tellAdmins(
  db: Db,
  {
    reason,
    since,
    worked,
  }: { reason: ModelTrouble; since: Date; worked: boolean },
  now: Date,
): Promise<void> {
  const dayAgo = new Date(now.getTime() - TELL_AGAIN_MS)
  const { count } = await db.modelState.updateMany({
    where: {
      id: ID,
      OR: [
        { toldReason: null },
        ...(worked ? [{ toldReason: { not: reason } }] : []),
        { toldAt: { lt: since < dayAgo ? since : dayAgo } },
      ],
    },
    data: { toldReason: reason, toldAt: now },
  })
  if (count === 0) return
  const admins = await db.user.findMany({ select: { email: true } })
  // With triage by sessions everywhere, only what others wrote waits for the model.
  const triages = await db.organization.count({ where: { triageBy: "api" } })
  const { subject, waits } = triages > 0 ? MODEL.mail : MODEL.mail.withoutTriage
  let sent = 0
  for (const { email } of admins) {
    const result = await sendMail(db, {
      to: email,
      subject,
      heading: subject,
      paragraphs: [MODEL.trouble[reason], waits],
      cta: { text: MODEL.mail.open, url: absolute(paths.issues()) },
      reason: MODEL.mail.reason,
    })
    if (result.ok) sent++
  }
  // Nobody got it: the next failure tries again.
  if (sent === 0) {
    await db.modelState.updateMany({
      where: { id: ID },
      data: { toldReason: null, toldAt: null },
    })
  }
}
