import { createHmac } from "node:crypto"

import { safeEqual } from "@kaperkunde/security"

import { paths } from "@/lib/core/urls"
import { env } from "@/lib/env"

/**
 * The private link to an issue's status page. Issue numbers can be guessed, so
 * the page opens only with this key. It belongs to the issue and does not
 * expire: the link in an old mail keeps working.
 */

export function statusKey(issueId: string): string {
  return createHmac("sha256", env().KAIDO_AUTH_SECRET)
    .update(`portal-status.${issueId}`)
    .digest("base64url")
}

export function isStatusKey(issueId: string, key: unknown): boolean {
  return typeof key === "string" && safeEqual(key, statusKey(issueId))
}

/** Only for somebody who reported or follows the issue, or has its link. */
export function statusPath(
  app: { slug: string; org: { slug: string } },
  issue: { id: string; number: number },
): string {
  return paths.status(app.org.slug, app.slug, issue.number, statusKey(issue.id))
}
