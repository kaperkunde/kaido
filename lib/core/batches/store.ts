import { createHash } from "node:crypto"

import type { Db } from "@/lib/db"
import type {
  MergeBatch,
  MergeBatchState,
  Prisma,
} from "@/lib/generated/prisma/client"

import type { Tested } from "./history"

export const BATCH_PREFIX = "kaido-batch/"
/** Put together here: a workflow runs once, on the finished one. */
const BUILD_PREFIX = "kaido-build/"

export const UNDER_WAY: MergeBatchState[] = [
  "waiting",
  "building",
  "testing",
  "landing",
]

/** One name for each base branch, so that a new push ends an old test run. */
export function branchFor(base: string): string {
  const plain = base.replace(/[^\w.-]/g, "-")
  return plain === base
    ? `${BATCH_PREFIX}${base}`
    : `${BATCH_PREFIX}${plain}-${createHash("sha256").update(base).digest("hex").slice(0, 6)}`
}

export const buildBranch = (branch: string) =>
  branch.replace(BATCH_PREFIX, BUILD_PREFIX)

export const batchKey = (repoId: string, base: string) => `${repoId}:${base}`

export type Member = { number: number; head: string }

export const membersOf = (batch: Pick<MergeBatch, "members">): Member[] =>
  Array.isArray(batch.members) ? (batch.members as Member[]) : []

export const lineOf = (event: string, now: Date, tested?: Tested) => ({
  at: now.toISOString(),
  event,
  ...(tested ? { tested } : {}),
})

/** As `movePull`: null when somebody else wrote to it first. */
export async function moveBatch(
  db: Db | Prisma.TransactionClient,
  batch: MergeBatch,
  change: Omit<Prisma.MergeBatchUncheckedUpdateManyInput, "timeline">,
  now: Date,
  event?: string,
  tested?: Tested,
): Promise<MergeBatch | null> {
  const state = (change.state as MergeBatchState | undefined) ?? batch.state
  const { count } = await db.mergeBatch.updateMany({
    where: { id: batch.id, version: batch.version },
    data: {
      ...change,
      version: batch.version + 1,
      updatedAt: now,
      ...(UNDER_WAY.includes(state)
        ? {}
        : { activeKey: null, finishedAt: now }),
      ...(event
        ? {
            timeline: [
              ...(Array.isArray(batch.timeline)
                ? (batch.timeline as Prisma.InputJsonArray)
                : []),
              lineOf(event, now, tested),
            ],
          }
        : {}),
    },
  })
  return count === 0
    ? null
    : db.mergeBatch.findUniqueOrThrow({ where: { id: batch.id } })
}
