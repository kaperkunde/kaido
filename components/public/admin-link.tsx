"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import { paths } from "@/lib/core/urls"
import { publicStrings as t } from "@/lib/strings/public"

/**
 * The way to the admin side in the footer of the support home. Only there:
 * the footer is shared with the portals, where reporters have no use for it.
 */
export function AdminLink() {
  if (usePathname() !== paths.home()) return null
  return (
    <Link
      href={paths.signIn()}
      className="inline-flex min-h-11 items-center hover:underline"
    >
      {t.adminSignIn}
    </Link>
  )
}
