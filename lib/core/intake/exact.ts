import type { DbTx } from "@/lib/db"

import { RECENTLY_CLOSED_DAYS } from "./match"

/**
 * Reports with the same text, found without a model. "The same" is the
 * database's `report_text_key`: only whitespace, line endings and Unicode form
 * are set aside. Case, numbers and punctuation count.
 */

export type ExactMatch = {
  issueId: string
  /** The report with that text; its vector, if it has one, is the same. */
  reportId: string
}

/**
 * The app's open or recently closed issue that already holds this text, in the
 * scope of `nearestIssue`: a duplicate answers with its original. An open one
 * goes before a closed one.
 */
export async function exactIssue(
  db: DbTx,
  { appId, text, now }: { appId: string; text: string; now: Date },
): Promise<ExactMatch | null> {
  const cutoff = new Date(now.getTime() - RECENTLY_CLOSED_DAYS * 86_400_000)
  // The md5 comparison is what the index answers.
  const [row] = await db.$queryRaw<ExactMatch[]>`
    SELECT COALESCE(original."id", i."id") AS "issueId", r."id" AS "reportId"
    FROM "Report" r
    JOIN "Issue" i ON i."id" = r."issueId"
    LEFT JOIN "Issue" original
      ON original."id" = i."duplicateOfId" AND original."appId" = i."appId"
    WHERE r."appId" = ${appId}
      AND md5(report_text_key(r."text")) = md5(report_text_key(${text}::text))
      AND report_text_key(r."text") = report_text_key(${text}::text)
      AND r."kind" = 'report'
      AND i."appId" = ${appId}
      AND NOT i."appUndecided"
      AND NOT COALESCE(original."confidential", i."confidential")
      AND (i."status" <> 'closed' OR i."closedAt" > ${cutoff.toISOString()}::timestamp
        OR original."id" IS NOT NULL)
    ORDER BY (COALESCE(original."status", i."status") = 'closed'), i."number",
      (r."embedding" IS NULL), r."createdAt", r."id"
    LIMIT 1`
  return row ?? null
}

/**
 * Whether the issue got anything to read after `since`. A report that repeats
 * one the issue already had by then says nothing new; a reply always does.
 * `by`: only what these reporters sent counts.
 */
export async function hasNews(
  db: DbTx,
  issueId: string,
  since: Date,
  by: string[] | null = null,
): Promise<boolean> {
  const at = since.toISOString()
  const [row] = await db.$queryRaw<{ news: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM "Report" n
      WHERE n."issueId" = ${issueId}
        AND (${by}::text[] IS NULL OR n."reporterId" = ANY(${by}::text[]))
        AND COALESCE(n."confirmedAt", n."createdAt") > ${at}::timestamp
        AND (n."kind" <> 'report' OR NOT EXISTS (
          SELECT 1 FROM "Report" o
          WHERE o."appId" = n."appId"
            AND md5(report_text_key(o."text")) = md5(report_text_key(n."text"))
            AND report_text_key(o."text") = report_text_key(n."text")
            AND o."issueId" = n."issueId"
            AND o."kind" = 'report'
            AND COALESCE(o."confirmedAt", o."createdAt") <= ${at}::timestamp))
    ) AS news`
  return row?.news ?? false
}
