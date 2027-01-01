import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import type { Db } from "@/lib/db"
import type { PullRun } from "@/lib/generated/prisma/client"
import { JUDGE, PULL_RUN } from "@/lib/strings/pulls"

import { failuresOf } from "./failures"
import { readHold } from "./hold"
import { changedOtherwise } from "./rebase"
import type { AppRule } from "./rule"
import { isOver } from "./store"
import { ruleSection } from "./task"

type Linked = { forge: ForgeAdapter; repo: RepoName }

/** How a run ends that needs no session: a person decides, and why. */
export type Spared = {
  outcome: string
  reason: string
  note?: string | null
  detail?: string
  waitsUntil?: Date
  ruleKey?: string | null
}

/**
 * What a session that only judges a green pull request would end with, where
 * Kaido knows it before: a step outside the code comes first, which no verdict
 * gets past, or a session left this very change to a person under this very
 * rule. Bots rebase their updates each time something else is merged. Null:
 * it has to be judged. What cannot be read never stops that.
 */
export async function sparedSession(
  db: Db,
  run: PullRun,
  linked: Linked,
  rule: { rule: string; appRules: AppRule[] },
  now: Date,
): Promise<Spared | null> {
  const held = await readHold(db, linked, {
    repoId: run.repoId,
    number: run.prNumber,
    head: run.headSha,
  })
  if (held.ok && held.step) {
    return { outcome: held.step, reason: held.step }
  }
  return leftBefore(db, run, linked, rule, now)
}

async function leftBefore(
  db: Db,
  run: PullRun,
  { forge, repo }: Linked,
  rule: { rule: string; appRules: AppRule[] },
  now: Date,
): Promise<Spared | null> {
  // A person who presses "Run the fixer" wants it looked at anew.
  if (run.trigger !== "schedule") return null
  const last = await db.pullRun.findFirst({
    where: {
      repoId: run.repoId,
      prNumber: run.prNumber,
      id: { not: run.id },
      worked: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  })
  if (
    !last?.reason ||
    // What it waited for has come.
    (last.waitsUntil && last.waitsUntil <= now) ||
    last.verdict !== "person" ||
    !isOver(last.state) ||
    last.baseRef !== run.baseRef ||
    last.title !== run.title ||
    // It was not green then, or the fixer changed it.
    last.conflicted ||
    last.startSha !== last.headSha ||
    failuresOf(last).some(({ checks }) => checks.length > 0) ||
    !last.taskText?.includes(ruleSection(rule))
  ) {
    return null
  }
  const said = await db.message.count({
    where: {
      repoId: run.repoId,
      prNumber: run.prNumber,
      from: "person",
      createdAt: { gt: last.startedAt ?? last.createdAt },
    },
  })
  if (said > 0) return null
  const [before, after] = await Promise.all(
    [last.headSha, run.headSha].map((head) =>
      forge.compare(repo, run.baseRef, head),
    ),
  )
  if (
    !before?.ok ||
    !after?.ok ||
    after.files.length === 0 ||
    changedOtherwise(before, after, () => true).length > 0
  ) {
    return null
  }
  return {
    ...(last.waitsUntil
      ? {
          outcome: JUDGE.waits,
          waitsUntil: last.waitsUntil,
          ruleKey: last.ruleKey,
        }
      : { outcome: PULL_RUN.leftAlone }),
    reason: last.reason,
    note: last.note,
    detail: JUDGE.sameChange,
  }
}
