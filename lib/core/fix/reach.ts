import { BlockList, isIP } from "node:net"

import { publicFetch, type PublicFetchOptions } from "@kaperkunde/security/net"

/**
 * How Kaido reaches a session provider that was connected in the settings. It
 * may be in a network of one's own, but not at a link-local address: there a
 * machine finds its cloud's own services, never a sessions server.
 */

const LINK_LOCAL = new BlockList()
LINK_LOCAL.addSubnet("169.254.0.0", 16, "ipv4")
LINK_LOCAL.addSubnet("fe80::", 10, "ipv6")
// The same service of one cloud, in IPv6.
LINK_LOCAL.addAddress("fd00:ec2::254", "ipv6")

/** False for such an address. A name is looked at once it is resolved. */
export function mayConnect(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").replace(/%.*$/, "")
  const family = isIP(bare)
  return family === 0 || !LINK_LOCAL.check(bare, family === 4 ? "ipv4" : "ipv6")
}

/** `fetch`, with each address checked as it connects, also after a redirect. */
export const reach = (async (input: string | URL, init?: RequestInit) =>
  publicFetch(input, {
    ...(init as PublicFetchOptions),
    allow: mayConnect,
    maxRedirects: 3,
  })) as unknown as typeof fetch
