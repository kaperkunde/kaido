import "server-only"

import { cookies } from "next/headers"
import { cache } from "react"

import {
  endSession,
  SESSION_DAYS,
  sessionEmail,
} from "@/lib/core/portal/account"
import { siteUrl } from "@/lib/core/urls"
import { getDb } from "@/lib/db"

/** Which reporter this browser is signed in as. Never an admin's session. */

const REPORTER_COOKIE = "kaido_reporter"

export const currentReporter = cache(
  async (): Promise<{ email: string } | null> => {
    const token = (await cookies()).get(REPORTER_COOKIE)?.value
    const email = token ? await sessionEmail(getDb(), token) : null
    return email ? { email } : null
  },
)

/** Ends the session this browser had, so that none is left behind unseen. */
export async function setReporterSession(token: string): Promise<void> {
  await endReporterSession()
  ;(await cookies()).set(REPORTER_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: siteUrl().startsWith("https://"),
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  })
}

export async function endReporterSession(): Promise<void> {
  const store = await cookies()
  const token = store.get(REPORTER_COOKIE)?.value
  if (!token) return
  await endSession(getDb(), token)
  store.delete(REPORTER_COOKIE)
}
