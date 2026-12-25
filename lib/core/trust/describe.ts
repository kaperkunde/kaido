import { quoteUntrusted } from "@/lib/core/security/quote"
import { scrub } from "@/lib/core/fix/task"

import type { Requester } from "./evaluate"

/**
 * The lines Kaido writes above each report for the AI issue reviewer. Names
 * come from outside, so they are quoted; addresses are not sent at all.
 */

export type Described = {
  id: string
  channel: string
  /** channel admin: null when the report is not the admin's own. */
  adminId: string | null
  authorId: string | null
  authorLogin: string | null
  authorAssociation: string | null
  postedVia: string | null
  reporter: { externalId: string }
}

const ASSOCIATIONS: Record<string, string> = {
  OWNER: "owner",
  MEMBER: "member",
  COLLABORATOR: "collaborator",
  CONTRIBUTOR: "contributor",
  FIRST_TIME_CONTRIBUTOR: "first-time contributor",
  FIRST_TIMER: "first-time contributor",
}

const quoted = (value: string) => quoteUntrusted(value, { maxLength: 100 })

/** A label is an admin's word, kept to something that cannot read as more. */
export const cleanLabel = (label: string) =>
  label
    .replace(/[^\p{L}\p{N} _.-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)

function from(report: Described): string[] {
  if (report.channel === "admin") {
    return [
      report.adminId
        ? "From: an admin of this install."
        : "From: somebody who wrote to the team, for example by email. An admin passed it on.",
    ]
  }
  if (report.channel === "fixer") {
    return [
      "From: the coding agent of this install, about what stood in its way while it worked on something else. It may be wrong. It cannot answer a question.",
    ]
  }
  if (report.channel === "forge") {
    const who = report.authorId
      ? `From: GitHub account ${report.authorId}${
          ASSOCIATIONS[report.authorAssociation ?? ""]
            ? `, ${ASSOCIATIONS[report.authorAssociation ?? ""]}`
            : ""
        }.`
      : "From: a repository account Kaido has no id for."
    const app = report.postedVia?.replace(/^app:/, "")
    return [
      who,
      ...(report.authorLogin ? ["Login:", quoted(report.authorLogin)] : []),
      ...(app ? ["Posted for them by the app:", quoted(app)] : []),
    ]
  }
  if (report.channel === "monitor") {
    return [
      "From: Uptime Kuma, which watches the team's services. Nobody can answer a question. The cause can be outside the code. Kaido closes the issue once the service is back, unless a fix is under way.",
    ]
  }
  if (report.channel === "portal") {
    return ["From: somebody at the support portal."]
  }
  const { externalId } = report.reporter
  if (/^(anon|email):/.test(externalId)) {
    return ["From: somebody the app has no id for."]
  }
  return ["From: a user of the app, with this id:", quoted(scrub(externalId))]
}

export function fromLines(
  report: Described,
  requester: Requester | undefined,
): string[] {
  const label = cleanLabel(requester?.label ?? "")
  return [
    ...from(report),
    requester
      ? `Requester: trusted${label ? ` ("${label}")` : ""}, checked by Kaido.`
      : "Requester: not trusted.",
  ]
}
