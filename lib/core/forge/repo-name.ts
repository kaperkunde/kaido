import type { RepoName } from "@/lib/core/contracts/forge"

const PART = /^[A-Za-z0-9_.-]{1,100}$/

/** "owner/name", safe to put in a path; null when it is not one. */
export function parseRepoName(value: string): RepoName | null {
  const parts = value.trim().split("/")
  if (parts.length !== 2) return null
  const safe = parts.every((p) => PART.test(p) && p !== "." && p !== "..")
  return safe ? parts.join("/") : null
}
