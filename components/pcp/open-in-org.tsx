"use client"

import { useEffect } from "react"

import { PCP } from "@/lib/strings/pcp"

/**
 * Goes on in the organization a request is of. By loading the page: a redirect
 * from the server that comes right after signing in is followed without one, and
 * then never gets past the route that switches.
 */
export function OpenInOrg({ to }: { to: string }) {
  useEffect(() => window.location.replace(to), [to])
  return (
    <a href={to} className="inline-flex min-h-11 items-center underline">
      {PCP.request.open}
    </a>
  )
}
