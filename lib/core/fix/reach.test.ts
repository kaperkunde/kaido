import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import { afterAll, beforeAll, expect, it } from "vitest"

import { reach } from "./reach"

let server: Server
let base: string

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === "/away") {
      response.writeHead(307, { location: "http://169.254.1.1/mcp" }).end()
    } else if (request.url === "/moved") {
      response.writeHead(307, { location: "/mcp" }).end()
    } else {
      request.pipe(response)
    }
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise((done) => server.close(done)))

it("reaches a server in a network of one's own, also after a redirect", async () => {
  for (const path of ["/mcp", "/moved"]) {
    const response = await reach(base + path, { method: "POST", body: "hello" })
    expect(await response.text()).toBe("hello")
  }
})

it("does not connect to a link-local address, nor follow one there", async () => {
  for (const url of ["http://169.254.1.1/mcp", `${base}/away`]) {
    await expect(reach(url)).rejects.toThrow("private or local address")
  }
})
