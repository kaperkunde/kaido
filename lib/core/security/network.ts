import { isIPv6 } from "node:net"

/**
 * What a limit counts an address as: an IPv6 one by its /64, as whoever has one
 * of those has them all. Anything else stays as it is.
 */
export function networkOf(ip: string): string {
  if (!isIPv6(ip)) return ip
  const [head = "", tail] = ip.split("%")[0]!.split("::")
  const groups = (part: string | undefined) => (part ? part.split(":") : [])
  const [before, after] = [groups(head), groups(tail)]
  // A dotted IPv4 ending stands for two groups.
  const size = before.length + after.length + (ip.includes(".") ? 1 : 0)
  const all = [
    ...before,
    ...Array<string>(Math.max(0, 8 - size)).fill("0"),
    ...after,
  ]
  const network = all.slice(0, 4).map((group) => parseInt(group, 16))
  // Loopback and IPv4 written as IPv6: not one network.
  return network.every((group) => group === 0)
    ? ip
    : `${network.map((group) => group.toString(16)).join(":")}::/64`
}
