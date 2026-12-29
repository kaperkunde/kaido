import { fail, ok, type Result } from "@kaperkunde/next-kit"

import {
  answerOf,
  keepAccess,
  noteAccess,
  whyOf,
  type AccessAnswer,
  type Need,
} from "@/lib/core/fix/access"
import { heldRun } from "@/lib/core/fix/access-open"
import { isFinal } from "@/lib/core/fix/states"
import type { Db } from "@/lib/db"
import type { AccessRequest, FixRun } from "@/lib/generated/prisma/client"
import { ACCESS, ACCESS_WORDS, accessErrors } from "@/lib/strings/access"

import { unchanged, whyEachTime } from "./calls"
import { describeTool } from "./client"

/**
 * Tools that a run asks for before it calls them, or that triage says it will
 * need. One on the app's list is ready as it is. A person may allow another for
 * the run, whatever its arguments (`askForCall` looks for that). One that a
 * person has to see each time is not asked for here.
 */
export async function askForTools(
  db: Db,
  run: FixRun,
  needs: Need[],
  now: Date,
): Promise<Result<{ answers: AccessAnswer[] }>> {
  const { issue } = await db.fixRun.findUniqueOrThrow({
    where: { id: run.id },
    select: { issue: { select: { appId: true } } },
  })
  const answers: AccessAnswer[] = []
  for (const { name, why: said } of needs) {
    const found = await describeTool(db, run.orgId, name)
    if (!found.ok) {
      // It would not answer about the others either.
      if (found.code === "UNAVAILABLE" || found.code === "CONFLICT") {
        return found
      }
      answers.push({ name, state: "unknown", next: found.message })
      continue
    }
    if ((await whyEachTime(db, found, run.issueId)) !== null) {
      answers.push({ name, state: "each_time", next: ACCESS_WORDS.eachTime })
      continue
    }
    const why = whyOf(said)
    const asked = await db.$transaction(
      async (tx): Promise<Result<{ answer: AccessAnswer }>> => {
        const held = await heldRun(tx, run.id)
        if (isFinal(held.state)) return fail("CONFLICT", accessErrors.over)
        const listed = await tx.allowedTool.findUnique({
          where: { appId_tool: { appId: issue.appId, tool: name } },
        })
        const granted = listed !== null && unchanged(listed, found)
        const { tier, inputSchema } = found
        // A person's yes holds for the tool as it was, and the app's list only
        // while the tool is on it.
        const over = (row: AccessRequest) =>
          (row.state === "waiting" && granted) ||
          (row.state === "granted" &&
            !granted &&
            (row.decidedBy === null ||
              !unchanged({ ...row, tier: row.tier! }, found)))
        const kept = await keepAccess(
          tx,
          held,
          { kind: "tool", name, why, tier, inputSchema, granted },
          now,
          over,
        )
        if (!kept.ok) return kept
        if (kept.fresh) {
          const words = ACCESS.activity[granted ? "covered" : "asks"]
          await noteAccess(tx, held, words(held.number, name, why), now)
        }
        return ok({ answer: answerOf(kept.row) })
      },
    )
    if (!asked.ok) return asked
    answers.push(asked.answer)
  }
  return ok({ answers })
}
