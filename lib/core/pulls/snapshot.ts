import { z } from "zod"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"

import { upTo } from "@/lib/core/fix/cut"

import { DATABASES, type Database } from "./database"
import { storedDescription } from "./draft"

/** What a snapshot holds: the forge's words, cleaned and cut. */

/** Control characters, and the ones that reorder text on screen. */
const HIDDEN = /[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]+/gu

export const clean = (value: string, max: number) =>
  upTo(value.replace(HIDDEN, " ").trim(), max)

const item = z.object({
  number: z.number().int(),
  title: z.string(),
  author: z.string(),
  isBot: z.boolean(),
  draft: z.boolean(),
  /** A draft's, cleaned (draft.ts). Null: no draft, or not read yet. */
  description: z.string().nullable().default(null),
  base: z.string(),
  head: z.string(),
  ownBranch: z.boolean(),
  headSha: z.string().default(""),
  headByPerson: z.boolean().default(true),
  labels: z.array(z.string()),
  checks: z.enum([
    "passed",
    "failed",
    "running",
    "held",
    "cancelled",
    "none",
    "unknown",
  ]),
  pending: z.array(z.string()).default([]),
  failed: z.array(z.string()).default([]),
  cancelled: z.array(z.string()).default([]),
  /** Null: not all of them are known. */
  ran: z.array(z.string()).nullable().default(null),
  review: z.enum(["changes", "required"]).nullable().default(null),
  rules: z.enum(["blocked", "behind"]).nullable().default(null),
  conflicts: z.boolean().nullable(),
  /** When they were first seen on this head. Null: none, or not known. */
  conflictsSince: z.iso.datetime().nullable().default(null),
  /** When this head was first seen. Null: not known. */
  headSince: z.iso.datetime().nullable().default(null),
  createdAt: z.iso.datetime(),
  /** The databases it moves to another major version. Null: not read yet. */
  databases: z
    .array(
      z.object({
        database: z.enum(Object.keys(DATABASES) as [Database, ...Database[]]),
        from: z.string(),
        to: z.string(),
      }),
    )
    .nullable()
    .default(null),
  /** What it changes under .github, some of it. Null: not read yet. */
  ciFiles: z.array(z.string()).nullable().default(null),
  /** The files it changes, some of very many. Null: not read yet. */
  files: z.array(z.string()).nullable().default(null),
  /** The versions it writes, a line each (./update). Null: not read yet. */
  bumps: z.array(z.string()).nullable().default(null),
  /** All it does is release (./release). Null: not read yet. */
  releases: z.boolean().nullable().default(null),
  /**
   * The main branch's commit that this head was last seen missing from; empty
   * where it was missing once and has to be looked up again. Null: this head
   * was never seen missing (in-main.ts).
   */
  missingFrom: z.string().nullable().default(null),
  /** It goes into another branch, and main has its head already. */
  inMain: z.boolean().default(false),
  /** Kaido closed it since. The forge only lists open ones. */
  closed: z.boolean().default(false),
})

export type StoredPull = z.output<typeof item>

const names = (from: string[] = []) => from.map((name) => clean(name, 100))

export function toStored(pull: ForgeOpenPullRequest): StoredPull {
  return {
    number: pull.number,
    title: clean(pull.title, 300),
    author: clean(pull.author, 100),
    isBot: pull.isBot,
    draft: pull.draft,
    description:
      pull.draft && pull.body !== undefined
        ? storedDescription(pull.body)
        : null,
    base: clean(pull.base, 200),
    head: clean(pull.head, 200),
    ownBranch: pull.ownBranch,
    headSha: clean(pull.headSha, 64),
    headByPerson: pull.headByPerson,
    labels: pull.labels.slice(0, 20).map((label) => clean(label, 100)),
    checks: pull.checks,
    pending: names(pull.pending),
    failed: names(pull.failed),
    cancelled: names(pull.cancelled),
    ran: pull.ran ? names(pull.ran) : null,
    review: pull.review ?? null,
    rules: pull.rules ?? null,
    conflicts: pull.conflicts,
    conflictsSince: null,
    headSince: null,
    createdAt: pull.createdAt.toISOString(),
    databases: null,
    ciFiles: null,
    files: null,
    bumps: null,
    releases: null,
    missingFrom: null,
    inMain: false,
    closed: false,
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
