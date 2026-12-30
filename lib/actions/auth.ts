"use server"

import { authErrorMessage } from "@kaperkunde/auth"
import {
  fail,
  guarded,
  ok,
  textValues,
  type ActionState,
} from "@kaperkunde/next-kit"
import { resumeAuthorizeUrl } from "@kaperkunde/mcp/next"
import { checkRateLimit } from "@kaperkunde/security"
import { revalidatePath } from "next/cache"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { after } from "next/server"

import { changePassword, createAdmin } from "@/lib/core/auth"
import { mailSignIn } from "@/lib/core/portal/account"
import { cleanEmail, mayMail, mayMailAdmin } from "@/lib/core/portal/shared"
import { lastingKey } from "@/lib/core/security/counters"
import { networkOf } from "@/lib/core/security/network"
import { needsSetup, setupTokenMatches } from "@/lib/core/setup"
import { paths, siteUrl } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { getAuth } from "@/lib/server/auth"
import { clientIp, sameOrigin } from "@/lib/server/request"
import { currentAdmin } from "@/lib/server/session"
import { publicStrings } from "@/lib/strings/public"

/** Signing in, passwords, first setup and consent. Not admin actions, so not in the registry. */

const WINDOW = { max: 10, windowMs: 10 * 60 * 1000 }
const tooMany = () =>
  fail("RATE_LIMITED", "Too many attempts. Wait a few minutes and try again.")

async function limited(what: string, email?: string): Promise<boolean> {
  const keys = [`${what}:ip:${networkOf(await clientIp())}`]
  if (email) keys.push(lastingKey(`${what}:email`, email.toLowerCase()))
  return keys.map((key) => checkRateLimit(key, WINDOW).allowed).includes(false)
}

const text = (form: FormData, name: string) => String(form.get(name) ?? "")

/** What a sign-in can lead back to: a request whose link was opened. */
const REQUESTS = [
  ["connect", paths.connectProvider],
  ["pcp", paths.connectPcp],
  ["tools", paths.giveTools],
] as const

/**
 * Where to go after signing in: back to a connecting app, to the request whose
 * link was opened, or the overview. Never to an address given.
 */
function next(form: FormData): string {
  const resume = text(form, "resume")
  const query = new URLSearchParams(resume)
  const connecting = resumeAuthorizeUrl(resume)
  if (connecting) return connecting
  for (const [name, page] of REQUESTS) {
    const request = query.get(name)
    if (request && /^[a-z0-9]{1,40}$/i.test(request)) return page(request)
  }
  return paths.overview()
}

/** Never throws: nobody waits for it. */
async function mailLink(
  email: string,
  callbackURL: string,
  from: Headers,
  { reporters }: { reporters: boolean },
) {
  try {
    await getAuth().api.signInMagicLink({
      body: { email, callbackURL },
      headers: from,
    })
    if (reporters) await mailSignIn(getDb(), email)
  } catch (error) {
    // The message may hold the address.
    console.error(
      "[sign-in] could not mail a link",
      error instanceof Error ? error.name : "error",
    )
  }
}

export async function signIn(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  let signedIn = false
  // redirect() throws, so it stays outside guarded().
  const state = await guarded(
    async () => {
      const email = text(form, "email").trim()
      // Reporters have no password, and Enter presses the first button.
      const link =
        text(form, "intent") === "link" || text(form, "password") === ""
      if (link) {
        const address = cleanEmail(email)
        if (!address) return fail("INVALID", publicStrings.errors.emailBad)
        if ((await limited("link")) || !mayMailAdmin(address)) return tooMany()
        const reporters = mayMail(address)
        const [to, from] = [next(form), new Headers(await headers())]
        // Once answered: the time a mail takes would tell known addresses.
        after(() => mailLink(address, to, from, { reporters }))
        // The same for every address, so it does not tell who is an admin.
        return reporters
          ? ok()
          : fail("RATE_LIMITED", publicStrings.errors.tooManyMails)
      }
      if (await limited("sign-in", email)) return tooMany()
      try {
        await getAuth().api.signInEmail({
          body: { email, password: text(form, "password") },
          headers: await headers(),
        })
      } catch (error) {
        const body = (error as { body?: { code?: string } }).body
        return fail(
          "UNAUTHORIZED",
          authErrorMessage(body, "Could not sign you in."),
        )
      }
      signedIn = true
      return ok()
    },
    { values: textValues(form, ["password"]) },
  )
  if (signedIn) redirect(next(form))
  return state
}

/**
 * A signed-in admin's own password. It takes their browser's session, so it is
 * left out of the action registry and MCP has no such tool.
 */
export async function changePasswordAction(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  return guarded(async () => {
    if (!(await sameOrigin())) {
      return fail("FORBIDDEN", "That request came from another site.")
    }
    const admin = await currentAdmin()
    if (!admin) return fail("UNAUTHORIZED", "Sign in again.")
    if (await limited("password", admin.email)) return tooMany()
    const result = await changePassword(getDb(), getAuth(), {
      userId: admin.id,
      current: text(form, "current"),
      password: text(form, "password"),
      verify: text(form, "verify"),
      headers: await headers(),
    })
    if (result.ok) revalidatePath(paths.settings("admins"))
    return result
  })
}

export async function setUp(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const state = await guarded(
    async () => {
      if (await limited("setup")) return tooMany()
      if (!(await needsSetup(getDb()))) {
        return fail("CONFLICT", "This install already has an admin.")
      }
      if (!setupTokenMatches(text(form, "token").trim())) {
        return fail("FORBIDDEN", "That setup token is not right.", {
          field: "token",
        })
      }
      const created = await createAdmin(
        getAuth(),
        {
          name: text(form, "name").trim(),
          email: text(form, "email").trim(),
          password: text(form, "password"),
          verify: text(form, "verify"),
        },
        await headers(),
      )
      if (!created.ok) {
        return fail("INVALID", created.message, { field: created.field })
      }
      return ok()
    },
    { values: textValues(form, ["password", "verify", "token"]) },
  )
  if (state.status === "ok") redirect(paths.welcome())
  return state
}

export async function answerConsent(form: FormData): Promise<void> {
  const response = await getAuth().handler(
    new Request(`${siteUrl()}/api/auth/oauth2/consent`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: new URL(siteUrl()).origin,
        cookie: (await headers()).get("cookie") ?? "",
      },
      body: JSON.stringify({
        accept: text(form, "accept") === "yes",
        oauth_query: text(form, "query"),
      }),
    }),
  )
  const body = (await response.json().catch(() => ({}))) as {
    url?: string
    redirect_uri?: string
  }
  const url = body.url ?? body.redirect_uri
  redirect(url ?? `${paths.signIn()}?expired=1`)
}
