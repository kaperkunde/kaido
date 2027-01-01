import { scrub } from "@/lib/core/fix/scrub"
import type { Db, DbTx } from "@/lib/db"
import type { ReportLog } from "@/lib/generated/prisma/client"

import { bytesOf, LOG_NAME_MAX, LOGS_KEPT_DAYS } from "./log-limits"

/**
 * The log files that an app sends with a report. Untrusted text for the team
 * and the fixer alone: no public page, mail, webhook or forge gets them.
 * Secrets and addresses are taken out before one is stored, so that nobody can
 * read what was there.
 */

const DAY = 24 * 60 * 60 * 1000
const MIB = 1024 * 1024
/**
 * What one app's logs may take. Those that anybody can send without a key have
 * less, and a room of their own, so that they push out no others.
 */
export const APP_LOGS_MAX = { keyed: 500 * MIB, keyless: 100 * MIB }

type SentLog = { name: string; text: string }

/** The name of a file, on one line, whatever path came with it. */
function nameOf(name: string, index: number): string {
  const last = scrub(name.split(/[\\/]/).at(-1) ?? "")
    .toWellFormed()
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .trim()
  return last.slice(0, LOG_NAME_MAX) || `log-${index + 1}.txt`
}

/** As they are stored. An empty one is left out. */
export const cleanLogs = (logs: SentLog[]) =>
  logs.flatMap(({ name, text }, index) => {
    // Postgres stores no NUL character.
    const clean = scrub(text.replaceAll("\u0000", ""))
    return clean.trim()
      ? [{ name: nameOf(name, index), text: clean, bytes: bytesOf(clean) }]
      : []
  })

/**
 * Stores them under the app's intake lock. An app that has too much already
 * keeps the report without them: the report counts for more.
 */
export async function keepLogs(
  tx: DbTx,
  report: { id: string; appId: string; keyless: boolean },
  logs: ReturnType<typeof cleanLogs>,
  now: Date,
): Promise<void> {
  if (logs.length === 0) return
  const { _sum } = await tx.reportLog.aggregate({
    where: { report: { appId: report.appId, keyless: report.keyless } },
    _sum: { bytes: true },
  })
  const size = logs.reduce((sum, log) => sum + log.bytes, _sum.bytes ?? 0)
  const max = APP_LOGS_MAX[report.keyless ? "keyless" : "keyed"]
  if (size > max) {
    console.warn(`[intake] no room for more logs of app ${report.appId}`)
    return
  }
  await tx.reportLog.createMany({
    data: logs.map((log) => ({ ...log, reportId: report.id, createdAt: now })),
  })
}

/** For a copy of a report on another issue. They are deleted at the same time. */
export async function copyLogs(
  tx: DbTx,
  fromReportId: string,
  toReportId: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "ReportLog" ("id", "reportId", "name", "text", "bytes", "createdAt")
    SELECT gen_random_uuid()::text, ${toReportId}, "name", "text", "bytes", "createdAt"
    FROM "ReportLog" WHERE "reportId" = ${fromReportId}`
}

/** One that this organization has, or null. */
export const findLog = (
  db: Db,
  orgId: string,
  id: string,
): Promise<ReportLog | null> =>
  db.reportLog.findFirst({ where: { id, report: { app: { orgId } } } })

/** As a file. Never as a page: what is in it was written by anybody. */
export function logResponse(
  { name, text }: Pick<ReportLog, "name" | "text">,
  { download = false } = {},
): Response {
  const safe = name.replace(/[^\w.-]/g, "_")
  // Its own ending could be one that a computer runs.
  const file = /\.(log|txt)$/i.test(safe) ? safe : `${safe}.txt`
  return new Response(text, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `${download ? "attachment" : "inline"}; filename="${file}"`,
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  })
}

/** Of one answer to an agent. */
const PART_CHARS = 20_000

/**
 * A part of a log, from a line on, or of the lines that hold some words. Each
 * line has its number in front. `next` is the line to go on from.
 */
export function partOfLog(
  text: string,
  {
    from = 1,
    search,
    max = PART_CHARS,
  }: { from?: number; search?: string; max?: number },
): { lines: number; text: string; next: number | null } {
  const lines = text.split(/\r\n?|\n/)
  const words = search?.toLowerCase()
  const part: string[] = []
  let left = max
  for (let number = from; number <= lines.length; number++) {
    const line = lines[number - 1]!
    if (words && !line.toLowerCase().includes(words)) continue
    const shown = `${number}: ${line}`
    if (shown.length + 1 > left) {
      if (part.length > 0) {
        return { lines: lines.length, text: part.join("\n"), next: number }
      }
      // One line that is too long for any answer.
      part.push(`${shown.slice(0, max)} [trimmed]`)
      left = 0
      continue
    }
    part.push(shown)
    left -= shown.length + 1
  }
  return { lines: lines.length, text: part.join("\n"), next: null }
}

/** Once a minute: deletes those that were kept long enough. */
export async function tick(db: Db, now: Date): Promise<string> {
  const before = new Date(now.getTime() - LOGS_KEPT_DAYS * DAY)
  const { count } = await db.reportLog.deleteMany({
    where: { createdAt: { lt: before } },
  })
  return count === 0 ? "idle" : `${count} logs deleted`
}
