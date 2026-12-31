"use server"

import {
  fail,
  field,
  guarded,
  ok,
  textValues,
  type ActionState,
  type Result,
} from "@kaperkunde/next-kit"
import { cookies } from "next/headers"
import { redirect } from "next/navigation"

import {
  mailUnconfirmed,
  maySignIn,
  previewSignIn,
  redeemSignIn,
  startSession,
} from "@/lib/core/portal/account"
import { findApp, type PublicApp } from "@/lib/core/portal/apps"
import { redeemLink } from "@/lib/core/portal/confirm"
import { changeAddress, resendLink } from "@/lib/core/portal/pending"
import { submitReply } from "@/lib/core/portal/reply"
import { CONFIRM_HOURS, gone } from "@/lib/core/portal/shared"
import { plusOne, requestFollow } from "@/lib/core/portal/status"
import { statusPath } from "@/lib/core/portal/status-link"
import { submitReport } from "@/lib/core/portal/submit"
import { paths, siteUrl } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import {
  currentReporter,
  endReporterSession,
  setReporterSession,
  signedInEmail,
} from "@/lib/server/reporter"
import { clientIp } from "@/lib/server/request"
import { publicStrings } from "@/lib/strings/public"

/** The public forms. No admin is signed in, so none is in the registry. */

const PENDING_COOKIE = "kaido_pending"

async function appOf(form: FormData): Promise<PublicApp | null> {
  return findApp(getDb(), field(form, "org"), field(form, "app"))
}

async function setPending(token: string) {
  ;(await cookies()).set(PENDING_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: siteUrl().startsWith("https://"),
    path: "/",
    maxAge: CONFIRM_HOURS * 60 * 60,
  })
}

const pendingCookie = async () =>
  (await cookies()).get(PENDING_COOKIE)?.value ?? ""

/** Runs a form against its app; redirect() stays outside guarded(). */
async function run<T extends object>(
  form: FormData,
  work: (app: PublicApp) => Promise<Result<T>>,
): Promise<{ state: ActionState<T>; app: PublicApp | null }> {
  let found: PublicApp | null = null
  const state = await guarded<T>(
    async () => {
      found = await appOf(form)
      return found ? work(found) : (gone() as Result<T>)
    },
    { values: textValues(form) },
  )
  return { state, app: found }
}

export async function sendReport(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  let target = ""
  const { state } = await run(form, async (app) => {
    const result = await submitReport(getDb(), {
      app,
      text: field(form, "text"),
      email: field(form, "email"),
      signedInAs: await signedInEmail(),
      honeypot: field(form, "website"),
      ip: await clientIp(),
    })
    if (!result.ok) return result
    const org = app.org.slug
    if (result.kind === "check_email") {
      await setPending(result.pending)
      target =
        paths.portalCheckEmail(org, app.slug) +
        (result.mailed ? "" : "?mail=failed")
    } else if (result.kind === "sent" && result.issue) {
      target = `${statusPath(app, result.issue)}&sent=1`
    } else {
      target = `${paths.portal(org, app.slug)}?sent=1`
    }
    return ok()
  })
  if (target) redirect(target)
  return state
}

export async function sendReply(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  let target = ""
  const { state } = await run(form, async (app) => {
    const result = await submitReply(getDb(), {
      app,
      token: field(form, "reply"),
      text: field(form, "text"),
      ip: await clientIp(),
    })
    if (!result.ok) return result
    // A confidential issue has no page.
    target =
      app.portalEnabled && !result.issue.confidential
        ? `${statusPath(app, result.issue)}&sent=1`
        : `${paths.portal(app.org.slug, app.slug)}?sent=1`
    return ok()
  })
  if (target) redirect(target)
  return state
}

export async function resendConfirmation(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const { state } = await run(form, async (app) =>
    resendLink(getDb(), app, await pendingCookie()),
  )
  return state
}

export async function sendToOtherAddress(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  let target = ""
  const { state } = await run(form, async (app) => {
    const result = await changeAddress(
      getDb(),
      app,
      await pendingCookie(),
      field(form, "email"),
    )
    if (!result.ok) return result
    await setPending(result.pending)
    target =
      paths.portalCheckEmail(app.org.slug, app.slug) +
      (result.mailed ? "" : "?mail=failed")
    return ok()
  })
  if (target) redirect(target)
  return state
}

/** Asked again here: this browser may have signed in since the page opened. */
const agreed = async (email: string, form: FormData) =>
  maySignIn(
    email,
    (await currentReporter())?.email ?? null,
    field(form, "replaces"),
  )

export async function confirmLink(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  let target = ""
  const { state } = await run(form, async (app) => {
    const result = await redeemLink(getDb(), app, field(form, "token"))
    if (!result.ok) return result
    ;(await cookies()).delete(PENDING_COOKIE)
    if (result.signIn && (await agreed(result.signIn, form))) {
      const session = await startSession(getDb(), { email: result.signIn })
      if (session) await setReporterSession(session.token)
    }
    target =
      result.issue && app.portalEnabled && !result.issue.confidential
        ? `${statusPath(app, result.issue)}&confirmed=1`
        : `${paths.portal(app.org.slug, app.slug)}?confirmed=1`
    return ok()
  })
  if (target) redirect(target)
  return state
}

export async function signInByLink(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const state = await guarded(async () => {
    const token = field(form, "token")
    const link = previewSignIn(token)
    // Before the link is used up.
    if (link && !(await agreed(link.email, form))) {
      return fail("CONFLICT", publicStrings.errors.otherSession)
    }
    const result = await redeemSignIn(getDb(), token)
    if (!result.ok) return result
    await setReporterSession(result.token)
    return ok()
  })
  if (state.status === "ok") redirect(paths.myIssues())
  return state
}

export async function confirmEarlier(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  return guarded(async () => {
    const reporter = await currentReporter()
    if (!reporter) return gone()
    return mailUnconfirmed(getDb(), {
      email: reporter.email,
      reportId: field(form, "report"),
    })
  })
}

export async function signOutReporter(): Promise<void> {
  await endReporterSession()
  redirect(paths.home())
}

const issueNumber = (form: FormData) => Number(field(form, "number"))

export async function followIssue(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const { state } = await run(form, async (app) =>
    requestFollow(getDb(), {
      app,
      number: issueNumber(form),
      key: field(form, "key"),
      email: field(form, "email"),
      ip: await clientIp(),
    }),
  )
  return state
}

export async function addPlusOne(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const { state } = await run(form, async (app) => {
    const result = await plusOne(getDb(), {
      app,
      number: issueNumber(form),
      key: field(form, "key"),
      ip: await clientIp(),
    })
    return result.ok ? ok() : fail(result.code, result.message)
  })
  return state
}
