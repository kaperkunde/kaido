import { buttonVariants } from "@kaperkunde/ui/button"
import Link from "next/link"

import { paths } from "@/lib/core/urls"
import { publicStrings as t } from "@/lib/strings/public"

/** Top right on every public page: to sign in, or home for who already is. */
export function HomeLink({ who }: { who: "admin" | "reporter" | null }) {
  const [href, label] =
    who === "admin"
      ? [paths.overview(), t.adminHome]
      : who === "reporter"
        ? [paths.myIssues(), t.myIssues]
        : [paths.signIn(), t.signIn]
  return (
    <Link href={href} className={`${buttonVariants()} min-h-11`}>
      {label}
    </Link>
  )
}
