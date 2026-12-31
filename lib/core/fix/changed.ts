import { hashToken } from "@/lib/core/security/tokens"
import { quoteUntrusted } from "@/lib/core/security/quote"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"

import { sendKeys } from "./findings"
import { fixerOf } from "./fixer"
import { leftOutOf } from "./keyless"
import { scrub } from "./scrub"
import { LISTENING } from "./states"

/** Built on trust at first: its task has only the requester's words. */
const onTrustedWords = async (db: Db, { verdictId }: FixRun) =>
  verdictId !== null &&
  (await db.verdict.count({
    where: { id: verdictId, trustedName: { not: null } },
  })) > 0

/**
 * Tells a run's session at work that the fix which asked for its change has
 * another interface now (`passOn` in `findings.ts`). Only where its task had
 * that report too: never a trusted run, nor one that was left out. One it did
 * not take goes again with the run's next pass.
 */
export async function tellChange(db: Db, run: FixRun): Promise<void> {
  if (!run.sessionId || run.trustedPerson !== null) return
  const { toldChangeAt: before } = run
  const findings = await db.fixerFinding.findMany({
    where: {
      issueId: run.issueId,
      aside: false,
      changedAt: before ? { gt: before } : { not: null },
    },
    select: { id: true },
  })
  if (findings.length === 0 || (await onTrustedWords(db, run))) return
  const reports = await db.report.findMany({
    where: {
      issueId: run.issueId,
      channel: "fixer",
      sendKeyHash: {
        in: findings.map(({ id }) => hashToken(sendKeys.filed(id))),
      },
      NOT: await leftOutOf(db, run),
    },
    orderBy: { createdAt: "asc" },
    select: { text: true },
  })
  if (reports.length === 0) return
  // Claimed first, so that no two passes send it.
  const mine = { id: run.id, sessionId: run.sessionId }
  const { count } = await db.fixRun.updateMany({
    where: { ...mine, state: { in: LISTENING }, toldChangeAt: before },
    data: { toldChangeAt: new Date() },
  })
  if (count === 0) return
  const sent = await (
    await fixerOf(db, run)
  ).send(
    run.sessionId,
    [
      FINDING.changedWords,
      ...reports.map(({ text }) =>
        quoteUntrusted(scrub(text), { label: "changed request" }),
      ),
    ].join("\n\n"),
  )
  await db.fixRun.updateMany({
    where: mine,
    // The time it went in, or later, as for a comment.
    data: { toldChangeAt: sent.ok ? new Date() : before },
  })
}
