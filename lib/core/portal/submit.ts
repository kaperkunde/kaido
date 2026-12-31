import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { IngestInput } from "@/lib/core/contracts/seams"
import { ingestReport } from "@/lib/core/intake/ingest"
import { formRules, type PublicApp } from "@/lib/core/portal/apps"
import { mailReportLink } from "@/lib/core/portal/mails"
import {
  cleanEmail,
  gone,
  hashIp,
  HOUR,
  MAX_TEXT,
  mayMail,
  sign,
  tooMany,
  within,
} from "@/lib/core/portal/shared"
import { listedEntries } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import { publicStrings } from "@/lib/strings/public"

const t = publicStrings.errors

export type SubmitInput = {
  app: PublicApp
  text: string
  email: string
  /** The address this browser is signed in with: proven, when it is `email`. */
  signedInAs?: string | null
  /** The hidden field people never see; a bot fills it. */
  honeypot: string
  ip: string
  /** The sender's name for this one report. Sent again, it is stored once. */
  sendKey?: string | null
  /** Sent through the API without a key, not with the form. */
  keyless?: boolean
  /** Log files, already capped. The form takes none. */
  logs?: IngestInput["logs"]
  now?: Date
}

/**
 * Reports of people whose address is not proven, in 10 minutes. However many
 * networks they come from, each costs storage and the AI's work. The form and
 * the API without a key each have these for themselves, so that neither uses up
 * the other's.
 */
export const APP_LIMIT = 30
export const INSTALL_LIMIT = 100

export type Submitted =
  /** Dropped as a bot's: shown as sent. */
  | { kind: "ignored" }
  | { kind: "sent"; issue: { id: string; number: number } | null }
  | {
      kind: "check_email"
      /** Null while the report is held until the address is confirmed. */
      issue: { id: string; number: number } | null
      /** Keeps the check-email page to the one who sent the report. */
      pending: string
      mailed: boolean
    }

export function checkText(value: string): Result<{ text: string }> {
  const text = value.trim()
  if (text.length < 10) {
    return fail("INVALID", t.textShort, { field: "text" })
  }
  if (text.length > MAX_TEXT) {
    return fail("INVALID", t.textLong, { field: "text" })
  }
  return ok({ text })
}

export async function submitReport(
  db: Db,
  input: SubmitInput,
): Promise<Result<Submitted>> {
  const { app, now = new Date() } = input
  if (!app.portalEnabled) return gone()
  if (input.honeypot) return ok({ kind: "ignored" as const })

  const checked = checkText(input.text)
  if (!checked.ok) return checked

  const rules = formRules(app)
  const given = cleanEmail(input.email)
  const signedIn =
    rules.signedInAllowed && given !== null && given === input.signedInAs
  const typed = rules.askEmail || signedIn ? input.email.trim() : ""
  const email = typed ? given : null
  if (typed && !email) {
    return fail("INVALID", t.emailBad, { field: "email" })
  }
  if (!email && rules.emailRequired) {
    return fail(
      "INVALID",
      app.portalRequireConfirmation ? t.emailNeeded : t.anonymousOff,
      { field: "email" },
    )
  }

  const ipHash = hashIp(input.ip)
  if (!within(5, HOUR / 6, `report:ip:${ipHash}`)) return tooMany()

  // From a trusted address nothing is reviewed, merged or closed before the
  // owner has confirmed it: until then it is anybody's. Being signed in is not
  // enough for that, as it lasts so long.
  const listed =
    email !== null &&
    app.acceptedTrust.includes("verified_email") &&
    (
      await listedEntries(
        db,
        { orgId: app.orgId, appId: app.id },
        { emails: [email] },
      )
    ).length > 0
  const proven = signedIn && !listed
  const way = input.keyless ? "keyless" : "form"
  // Not for a proven address, so that a flood does not shut those people out.
  if (
    !proven &&
    !(
      within(APP_LIMIT, HOUR / 6, `report:${way}:app:${app.id}:*`) &&
      within(INSTALL_LIMIT, HOUR / 6, `report:${way}:all:*`)
    )
  ) {
    return tooMany()
  }
  // Apart from the mails, so that nobody else can use up a signed-in one's.
  const allowed =
    !email ||
    (proven ? within(5, HOUR, `report:email:${email}`) : mayMail(email))
  if (!allowed) return tooMany()

  // Without a key, the answer must not tell who is blocked: like a listed
  // address's, the report is held, and its link then says so to the owner.
  const blocked =
    input.keyless === true &&
    email !== null &&
    (await db.reporter.count({
      where: {
        appId: app.id,
        externalId: `email:${email}`,
        blockedAt: { not: null },
      },
    })) > 0

  const ingested = await ingestReport(db, {
    appId: app.id,
    channel: "portal",
    text: checked.text,
    reporter: { email, emailConfirmed: proven },
    ipHash,
    holdForConfirmation:
      Boolean(email) && !proven && (rules.holdEmail || listed || blocked),
    keyless: input.keyless,
    logs: input.logs,
    // Apart from the keys an app's own server uses: a stranger could take one,
    // and that report would then be refused.
    sendKey: input.sendKey ? `portal:${input.sendKey}` : null,
    now,
  })
  if (!ingested.ok) return ingested
  const { report, issue } = ingested

  // Sent again: with the link used, there is nothing left to mail.
  if (!email || proven || report.confirmedAt) {
    return ok({ kind: "sent" as const, issue: issue ?? null })
  }
  const mail = await mailReportLink(
    db,
    app,
    { reportId: report.id, email },
    now,
  )
  return ok({
    kind: "check_email" as const,
    issue: issue ?? null,
    pending: sign("pending", { r: report.id, e: email }, now),
    mailed: mail.ok,
  })
}
