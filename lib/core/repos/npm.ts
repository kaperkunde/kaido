import { overrides } from "@/lib/core/overrides"

/**
 * The public npm registry: which version of a package is the newest, and since
 * when. No account and no token. Only names found in a public repository are
 * asked for (`fix/release.ts`, `pulls/age.ts`).
 */

const REGISTRY = "https://registry.npmjs.org"
const TIMEOUT_MS = 15_000
const NAME_MAX = 214

const PART = "[a-z0-9~_-][a-z0-9._~-]*"
const NAME = new RegExp(`^(?:@${PART}/)?${PART}$`)
/** A version ends up in a task and on screens. */
const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][\w.+-]{1,60})?$/

/** The package somebody named, or null. */
export function readPackageName(text: string | undefined): string | null {
  const name = (text ?? "").trim().replace(/^`(.*)`$/, "$1")
  return name.length <= NAME_MAX && NAME.test(name) ? name : null
}

export type NpmVersion = { version: string; publishedAt: Date }

/**
 * What an install without a version gets (the tag "latest"), so neither a
 * prerelease nor a fix for an old line. Null: there is none, or the registry
 * did not say. "silent": it could not be reached, or not in time.
 */
export async function latestVersion(
  name: string,
): Promise<NpmVersion | "silent" | null> {
  const data = await packument(name)
  if (data === null || data === "silent") return data
  const version = data["dist-tags"]?.latest
  if (typeof version !== "string" || !VERSION.test(version)) return null
  const publishedAt = timeOf(data, version)
  return publishedAt && { version, publishedAt }
}

/** When this version came out. Null: the registry did not say. */
export async function publishedAt(
  name: string,
  version: string,
): Promise<Date | null> {
  const data = await packument(name)
  return data === null || data === "silent" ? null : timeOf(data, version)
}

type Packument = {
  "dist-tags"?: { latest?: unknown }
  time?: Record<string, unknown>
}

function timeOf(data: Packument, version: string): Date | null {
  const at = new Date(String(data.time?.[version]))
  return Number.isNaN(+at) ? null : at
}

async function packument(name: string): Promise<Packument | "silent" | null> {
  try {
    const response = await (overrides.npm ?? fetch)(
      `${REGISTRY}/${name.replace("/", "%2f")}`,
      {
        headers: { accept: "application/json", "user-agent": "kaido" },
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    )
    if (!response.ok) return null
    return Object(await response.json()) as Packument
  } catch {
    return "silent"
  }
}

/** The newest version, or null. "later": not asked now. */
export type AskRegistry = (name: string) => Promise<NpmVersion | "later" | null>

/**
 * For one pass: each package is asked for once, and after the first silence no
 * other one is. So a registry that hangs holds a pass up once.
 */
export function askingOnce(): AskRegistry {
  const known = new Map<string, NpmVersion | null>()
  let silent = false
  return async (name) => {
    const before = known.get(name)
    if (before !== undefined) return before
    if (silent) return "later"
    const found = await latestVersion(name)
    silent = found === "silent"
    const answer = found === "silent" ? null : found
    known.set(name, answer)
    return answer
  }
}
