import { z } from "zod"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"

/** What a snapshot holds: the forge's words, cleaned and cut. */

/** Control characters, and the ones that reorder text on screen. */
const HIDDEN = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]+/gu

const clean = (value: string, max: number) =>
  value.replace(HIDDEN, " ").trim().slice(0, max)

const item = z.object({
  number: z.number().int(),
  title: z.string(),
  author: z.string(),
  isBot: z.boolean(),
  draft: z.boolean(),
  base: z.string(),
  head: z.string(),
  ownBranch: z.boolean(),
  headSha: z.string().default(""),
  labels: z.array(z.string()),
  checks: z.enum(["passed", "failed", "running", "none", "unknown"]),
  conflicts: z.boolean().nullable(),
  createdAt: z.iso.datetime(),
})

export type StoredPull = z.output<typeof item>

export function toStored(pull: ForgeOpenPullRequest): StoredPull {
  return {
    number: pull.number,
    title: clean(pull.title, 300),
    author: clean(pull.author, 100),
    isBot: pull.isBot,
    draft: pull.draft,
    base: clean(pull.base, 200),
    head: clean(pull.head, 200),
    ownBranch: pull.ownBranch,
    headSha: clean(pull.headSha, 64),
    labels: pull.labels.slice(0, 20).map((label) => clean(label, 100)),
    checks: pull.checks,
    conflicts: pull.conflicts,
    createdAt: pull.createdAt.toISOString(),
  }
}

/** A row that cannot be understood is left out, not shown wrong. */
export function storedPulls(items: unknown): StoredPull[] {
  if (!Array.isArray(items)) return []
  return items.flatMap((row) => {
    const parsed = item.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
}
