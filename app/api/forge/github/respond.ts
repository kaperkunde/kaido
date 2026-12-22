import { absolute, paths } from "@/lib/core/urls"
import { currentAdmin } from "@/lib/server/session"
import { forgeErrors } from "@/lib/strings/forge"

/** The browser's way back from GitHub. */

/** The admin, or the redirect to sign in. */
export async function callbackAdmin() {
  const admin = await currentAdmin()
  return admin ?? Response.redirect(absolute(paths.signIn()), 303)
}

export function plain(message: string = forgeErrors.setup): Response {
  return new Response(message, {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8" },
  })
}

/** Back where the admin started, saying how it went. */
export function back(
  returnTo: string | null | undefined,
  outcome: "connected" | "requested",
): Response {
  const url = new URL(absolute(returnTo ?? paths.apps()))
  url.searchParams.set("forge", outcome)
  return Response.redirect(url, 303)
}
