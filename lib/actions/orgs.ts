"use server"

import {
  fail,
  guarded,
  textValues,
  type ActionState,
} from "@kaperkunde/next-kit"
import { checkRateLimit } from "@kaperkunde/security"
import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"

import {
  listOrganizations,
  createOrganization,
  updateOrganization,
  getSetupProgress,
  listAdmins,
  inviteAdmin,
  revokeAdminInvite,
  removeAdmin,
  listAdminTokens,
  createAdminToken,
  revokeAdminToken,
} from "@/lib/core/actions/orgs"
import { acceptInvite } from "@/lib/core/orgs/admins"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { callAction } from "@/lib/server/action"
import { getAuth } from "@/lib/server/auth"
import { clientIp, sameOrigin } from "@/lib/server/request"
import { ORG_COOKIE } from "@/lib/server/session"

export const listOrganizationsAction = callAction(listOrganizations)
export const createOrganizationAction = callAction(createOrganization)
export const updateOrganizationAction = callAction(updateOrganization)
export const getSetupProgressAction = callAction(getSetupProgress)
export const listAdminsAction = callAction(listAdmins)
export const inviteAdminAction = callAction(inviteAdmin)
export const revokeAdminInviteAction = callAction(revokeAdminInvite)
export const removeAdminAction = callAction(removeAdmin)
export const listAdminTokensAction = callAction(listAdminTokens)
export const createAdminTokenAction = callAction(createAdminToken)
export const revokeAdminTokenAction = callAction(revokeAdminToken)

/** create_organization, and switch to the new one. */
export async function createAndChooseOrganization(
  input: Parameters<typeof createOrganizationAction>[0],
) {
  const state = await createOrganizationAction(input)
  if (state.status === "ok") {
    ;(await cookies()).set(ORG_COOKIE, state.organization.slug, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    })
  }
  return state
}

/** The invited person, not signed in yet: not an admin action. */
export async function acceptInvitation(
  _previous: ActionState,
  form: FormData,
): Promise<ActionState> {
  const text = (name: string) => String(form.get(name) ?? "")
  const state = await guarded(
    async () => {
      const key = `invite:ip:${await clientIp()}`
      if (!checkRateLimit(key, { max: 10, windowMs: 10 * 60_000 }).allowed) {
        return fail(
          "RATE_LIMITED",
          "Too many attempts. Wait a few minutes and try again.",
        )
      }
      if (!(await sameOrigin())) {
        return fail("FORBIDDEN", "That request came from another site.")
      }
      return acceptInvite(getDb(), getAuth(), {
        token: text("token"),
        name: text("name"),
        password: text("password"),
        verify: text("verify"),
        headers: await headers(),
      })
    },
    { values: textValues(form, ["password", "verify", "token"]) },
  )
  // redirect() throws, so it stays outside guarded().
  if (state.status === "ok") redirect(paths.overview())
  return state
}
