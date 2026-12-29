import type { Db } from "@/lib/db"
import type { MergeBatch, Repo } from "@/lib/generated/prisma/client"
import { Prisma } from "@/lib/generated/prisma/client"
import { BATCH } from "@/lib/strings/batches"

import { BATCH_PREFIX, UNDER_WAY } from "./store"

export type BatchView = {
  /** Null: it is in none yet. */
  id: string | null
  state: "waiting" | "testing" | "splitting"
  /** No machine has taken its tests up. */
  queued: boolean
  /** Everything in it, in the order it is merged. */
  members: number[]
  /** What a card says that it waits for. */
  says: string
}

/** The batch of each pull request in line, by "<repo id>#<number>". */
export async function batchViews(
  db: Db,
  repoIds: string[],
): Promise<Map<string, BatchView>> {
  const entries = await db.mergeEntry.findMany({
    where: { repoId: { in: repoIds }, verdict: { equals: Prisma.DbNull } },
    include: { batch: true },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  })
  const inside = Map.groupBy(entries, ({ batchId }) => batchId)
  return new Map(
    entries.map(({ repoId, prNumber, base, batch, redBase }) => {
      const members = batch
        ? inside.get(batch.id)!.map((entry) => entry.prNumber)
        : [prNumber]
      const rest = members.filter((number) => number !== prNumber)
      const state = !batch
        ? ("waiting" as const)
        : batch.parentId
          ? ("splitting" as const)
          : ("testing" as const)
      const says = !batch
        ? redBase
          ? BATCH.redBase(base)
          : BATCH.waiting
        : batch.queued
          ? BATCH.queued(rest)
          : state === "splitting"
            ? BATCH.splitting(rest)
            : BATCH.testing(rest)
      return [
        `${repoId}#${prNumber}`,
        {
          id: batch?.id ?? null,
          state,
          queued: batch?.queued ?? false,
          members,
          says,
        },
      ] as const
    }),
  )
}

/** Whether a trial saw all of these run. */
export const isProven = ({
  slowChecks,
  batchProven,
}: Pick<Repo, "slowChecks" | "batchProven">) =>
  slowChecks.length > 0 &&
  slowChecks.every((name) => batchProven.includes(name))

export const trialView = (trial: MergeBatch | undefined) =>
  trial
    ? {
        state: UNDER_WAY.includes(trial.state)
          ? ("running" as const)
          : trial.state === "proven"
            ? ("passed" as const)
            : ("failed" as const),
        said: trial.outcome ?? trial.error,
        at: trial.updatedAt.toISOString(),
      }
    : null

/** What a person adds to the workflow: Kaido does not change it by itself. */
export function workflowLines(slowChecks: string[]): string {
  const names = slowChecks.map((name) => name.replace(/\s+/g, " ")).join(", ")
  return `# Beside what "on" has already:
on:
  push:
    branches: ["${BATCH_PREFIX}**"]

# On the same level as "on", so that a newer batch ends the test run of an
# older one. Everything else runs as before:
concurrency:
  group: \${{ github.workflow }}-\${{ startsWith(github.ref, 'refs/heads/${BATCH_PREFIX}') && github.ref || github.run_id }}
  cancel-in-progress: true

# In each job that is a slow check${names ? ` (${names})` : ""}:
    if: startsWith(github.ref, 'refs/heads/${BATCH_PREFIX}')`
}
