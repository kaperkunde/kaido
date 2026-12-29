import { overrides } from "@/lib/core/overrides"

/**
 * The public npm registry: which version of a package is the newest, and since
 * when. No account and no token. Only names found in a public repository are
 * asked for (`fix/release.ts`).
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
 * did not say.
 */
export async function latestVersion(name: string): Promise<NpmVersion | null> {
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
    const data = Object(await response.json()) as {
      "dist-tags"?: { latest?: unknown }
      time?: Record<string, unknown>
    }
    const version = data["dist-tags"]?.latest
    if (typeof version !== "string" || !VERSION.test(version)) return null
    const publishedAt = new Date(String(data.time?.[version]))
    return Number.isNaN(+publishedAt) ? null : { version, publishedAt }
  } catch {
    return null
  }
}
