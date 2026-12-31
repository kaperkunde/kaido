import type { ForgeFileChange } from "@/lib/core/contracts/forge"
import { onlyHeld } from "@/lib/core/forge/bots"
import type { PullRun } from "@/lib/generated/prisma/client"

import type { StoredPull } from "./snapshot"
import { MANIFEST } from "./uses"

/** What is known of a dependency bot's pull request without asking the forge. */

const UPDATE_BOT = /^(renovate(-bot)?|dependabot)(\[bot\])?$/i

/** Renovate or Dependabot opened it. */
export const isUpdate = (pull: Pick<StoredPull, "isBot" | "author">) =>
  pull.isBot && UPDATE_BOT.test(pull.author)

/**
 * Another check may still pass or fail. What only waits for the update's age
 * takes days and says nothing about the code.
 */
export const checksAreIn = ({ pending }: Pick<StoredPull, "pending">) =>
  pending.length === 0 || onlyHeld(pending)

/**
 * Whether what the fixer said of an update is about what is there now. The bot
 * rebases it for ever, and while it is the same update and still fails, that
 * changes nothing.
 */
export const sameUpdate = (
  run: Pick<PullRun, "title">,
  pull: Pick<StoredPull, "isBot" | "author" | "title" | "checks">,
) => isUpdate(pull) && pull.checks === "failed" && run.title === pull.title

/** Where versions are written beside the manifests. No lock files. */
const VERSIONS =
  /(^|\/)(pnpm-workspace\.ya?ml|[\w.-]*Dockerfile[\w.-]*|[\w.-]*compose[\w.-]*\.ya?ml|\.nvmrc|\.node-version|\.tool-versions)$|^\.github\/.+\.ya?ml$/i
const BUMPS_MAX = 100

/**
 * The lines it adds where versions are written, with their files. None where
 * there are too many to compare.
 */
export function bumpsOf(files: ForgeFileChange[]): string[] {
  const lines = files.flatMap(({ path, patch }) =>
    patch && (MANIFEST.test(path) || VERSIONS.test(path))
      ? patch
          .split("\n")
          .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
          .map((line) => line.slice(1).trim().replace(/,$/, ""))
          .filter(Boolean)
          .map((line) => `${path}: ${line}`)
      : [],
  )
  const all = [...new Set(lines)]
  return all.length > BUMPS_MAX ? [] : all
}

type Bumping = Pick<
  StoredPull,
  "number" | "base" | "isBot" | "author" | "bumps" | "closed"
>

/**
 * The open pull request of somebody else that makes the same update, often with
 * what it needs. The bot closes its own once that is merged.
 */
export function carriedBy(pull: Bumping, others: Bumping[]): number | null {
  const { bumps } = pull
  if (!bumps?.length || !isUpdate(pull)) return null
  const other = others.find(
    (one) =>
      one.number !== pull.number &&
      one.base === pull.base &&
      !one.closed &&
      !isUpdate(one) &&
      bumps.every((line) => one.bumps?.includes(line)),
  )
  return other?.number ?? null
}
