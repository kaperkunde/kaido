import "server-only"

import { fail, ok } from "@kaperkunde/next-kit"

import { sameOrigin } from "./request"
import { currentAdmin, currentOrg } from "./session"

/** The signed-in admin of a request from one of Kaido's own pages. */
export async function fromBrowser() {
  if (!(await sameOrigin())) {
    return fail("FORBIDDEN", "That request came from another site.")
  }
  const admin = await currentAdmin()
  const org = admin ? await currentOrg(admin) : null
  return admin && org
    ? ok({ admin, org })
    : fail("UNAUTHORIZED", "Sign in again.")
}
