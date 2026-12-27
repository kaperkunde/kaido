"use server"

import { fail, guarded, ok, type ActionState } from "@kaperkunde/next-kit"
import { revalidatePath } from "next/cache"
import { cookies } from "next/headers"

import { trustApiKey } from "@/lib/core/apps/keys"
import {
  createNewRequest,
  fileReport,
  listTrustedRequesters,
  proposeTrustedRequester,
  removeTrustedRequester,
  reportKaido,
} from "@/lib/core/actions/trust"
import { confirmTrusted } from "@/lib/core/trust/list"
import { getDb } from "@/lib/db"
import { callAction, formAction } from "@/lib/server/action"
import { sameOrigin } from "@/lib/server/request"
import { currentAdmin, currentOrg, ORG_COOKIE } from "@/lib/server/session"

export const listTrustedRequestersAction = callAction(listTrustedRequesters)
export const proposeTrustedRequesterAction = callAction(proposeTrustedRequester)
export const removeTrustedRequesterAction = callAction(removeTrustedRequester)
export const createRequestAction = formAction(createNewRequest, (form) => ({
  app: form.get("app"),
  text: form.get("text"),
  confidential: form.get("confidential") === "on",
}))
export const fileReportAction = formAction(fileReport, (form) => ({
  app: form.get("app"),
  email: form.get("email"),
  text: form.get("text"),
  confidential: form.get("confidential") === "on",
}))
export const reportKaidoAction = formAction(reportKaido, (form) => ({
  text: form.get("text"),
  confidential: form.get("confidential") === "on",
}))

/** report_kaido_problem, and switch to the organization the issue is in. */
export async function reportKaidoAndSwitch(
  ...args: Parameters<typeof reportKaidoAction>
) {
  const state = await reportKaidoAction(...args)
  if (state.status === "ok") {
    ;(await cookies()).set(ORG_COOKIE, state.organization, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    })
  }
  return state
}

/** The signed-in admin of a request from one of Kaido's own pages. */
async function fromBrowser() {
  if (!(await sameOrigin())) {
    return fail("FORBIDDEN", "That request came from another site.")
  }
  const admin = await currentAdmin()
  const org = admin ? await currentOrg(admin) : null
  return admin && org
    ? ok({ admin, org })
    : fail("UNAUTHORIZED", "Sign in again.")
}

/**
 * Adding to the list is for a signed-in admin's browser alone. It is left out
 * of the action registry on purpose, so MCP has no such tool.
 */
export async function confirmTrustedRequesterAction(input: {
  id: string
}): Promise<ActionState<object>> {
  return guarded<object>(async () => {
    const from = await fromBrowser()
    if (!from.ok) return from
    const { admin, org } = from
    const result = await confirmTrusted(getDb(), {
      orgId: org.id,
      id: String(input.id),
      by: { userId: admin.id, name: admin.name },
      now: new Date(),
    })
    // Also on a refusal, which may have brought the login up to date.
    revalidatePath("/", "layout")
    return result
  })
}

/** The same for a key: whoever holds it can then say who is trusted. */
export async function trustApiKeyAction(input: {
  app: string
  id: string
}): Promise<ActionState<object>> {
  return guarded<object>(async () => {
    const from = await fromBrowser()
    if (!from.ok) return from
    const result = await trustApiKey(getDb(), {
      orgId: from.org.id,
      app: String(input.app),
      id: String(input.id),
      by: from.admin.name,
      now: new Date(),
    })
    revalidatePath("/", "layout")
    return result
  })
}
