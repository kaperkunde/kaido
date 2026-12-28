import { expect, it } from "vitest"

import { networkOf } from "./network"

it("counts IPv6 by its /64, however it is written", () => {
  for (const ip of [
    "2001:db8:1:2::1",
    "2001:0DB8:0001:0002:ffff:0:0:9",
    "2001:db8:1:2:0:0:192.0.2.1",
  ]) {
    expect(networkOf(ip)).toBe("2001:db8:1:2::/64")
  }
  expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0::/64")
  expect(networkOf("2001:db8:1:3::1")).not.toBe(networkOf("2001:db8:1:2::1"))
})

it("leaves everything else as it is", () => {
  for (const ip of [
    "203.0.113.7",
    "::1",
    "::ffff:cb00:7107",
    "local",
    "h:ab",
  ]) {
    expect(networkOf(ip)).toBe(ip)
  }
})
