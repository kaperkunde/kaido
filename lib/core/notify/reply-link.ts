import { signToken, verifyToken } from "@/lib/core/security/hmac"
import { absolute, paths } from "@/lib/core/urls"
import { env } from "@/lib/env"

/**
 * The link in a question mail: it lets one reporter answer on one issue,
 * without signing in.
 */

const PURPOSE = "portal-reply"
const VALID_MS = 30 * 24 * 60 * 60 * 1000

export type ReplyClaim = { issueId: string; reporterId: string }

export function replyLink(
  org: string,
  app: string,
  claim: ReplyClaim,
  now: Date = new Date(),
): string {
  const token = signToken(
    env().KAIDO_AUTH_SECRET,
    PURPOSE,
    claim,
    new Date(now.getTime() + VALID_MS),
  )
  return absolute(paths.portalReply(org, app, token))
}

/** Null when the token is forged or old. */
export function readReplyToken(
  token: string,
  now: Date = new Date(),
): ReplyClaim | null {
  const value = verifyToken(env().KAIDO_AUTH_SECRET, PURPOSE, token, now)
  const claim = value as Partial<ReplyClaim> | null
  return typeof claim?.issueId === "string" &&
    typeof claim.reporterId === "string"
    ? { issueId: claim.issueId, reporterId: claim.reporterId }
    : null
}
