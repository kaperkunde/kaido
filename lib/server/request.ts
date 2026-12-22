import "server-only"

import { clientIpFromHeaders, isSameOrigin } from "@kaperkunde/security"
import { headers } from "next/headers"

import { siteUrl } from "@/lib/core/urls"
import { env } from "@/lib/env"

/** The caller's address, for rate limits. Hash it before storing it. */
export async function clientIp(from?: Headers): Promise<string> {
  return clientIpFromHeaders(from ?? (await headers()), {
    hops: env().KAIDO_TRUSTED_PROXY_HOPS,
  })
}

/** Whether a signed-in browser's request came from one of our own pages. */
export async function sameOrigin(): Promise<boolean> {
  return isSameOrigin(new Request(siteUrl(), { headers: await headers() }))
}
