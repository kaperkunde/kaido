import type { Db } from "@/lib/db"

/** What the model was used for, counted by month (UTC). */

export const MODEL_PURPOSES = [
  "review",
  "pull-opinion",
  "workflow",
  "card",
  "chat",
  "route",
  "check",
] as const
export type ModelPurpose = (typeof MODEL_PURPOSES)[number]

const monthOf = (at: Date) => at.toISOString().slice(0, 7)

/** Adds a call's requests. One that was refused used nothing. */
export async function countUsage(
  db: Db,
  purpose: ModelPurpose,
  requests: { inputTokens: number; outputTokens: number }[],
  now: Date,
): Promise<void> {
  if (requests.length === 0) return
  const sum = (key: "inputTokens" | "outputTokens") =>
    requests.reduce((total, request) => total + request[key], 0)
  const added = {
    calls: requests.length,
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
  }
  const key = { month: monthOf(now), purpose }
  // Two first calls at once must not clash.
  await db.modelUsage.createMany({ data: key, skipDuplicates: true })
  await db.modelUsage.update({
    where: { month_purpose: key },
    data: {
      calls: { increment: added.calls },
      inputTokens: { increment: added.inputTokens },
      outputTokens: { increment: added.outputTokens },
    },
  })
}

export async function usageThisMonth(db: Db, now: Date) {
  const month = monthOf(now)
  const rows = await db.modelUsage.findMany({ where: { month } })
  return {
    month,
    usage: MODEL_PURPOSES.flatMap((purpose) => {
      const row = rows.find((one) => one.purpose === purpose)
      return row
        ? [
            {
              purpose,
              calls: row.calls,
              inputTokens: Number(row.inputTokens),
              outputTokens: Number(row.outputTokens),
            },
          ]
        : []
    }),
  }
}
