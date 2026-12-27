import { buttonVariants } from "@kaperkunde/ui/button"
import Link from "next/link"

import { paths } from "@/lib/core/urls"
import { publicStrings as t } from "@/lib/strings/public"

/**
 * Top right on every public page: to sign in, or home for who already is. An
 * admin can be signed in as a reporter too, and gets both.
 */
export function HomeLinks({
  admin,
  reporter,
}: {
  admin: boolean
  reporter: boolean
}) {
  const links = [
    ...(reporter ? [[paths.myIssues(), t.myIssues] as const] : []),
    ...(admin ? [[paths.overview(), t.adminHome] as const] : []),
  ]
  if (links.length === 0) links.push([paths.signIn(), t.signIn])
  return links.map(([href, label]) => (
    <Link key={href} href={href} className={`${buttonVariants()} min-h-11`}>
      {label}
    </Link>
  ))
}
