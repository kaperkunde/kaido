import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

/** A local stand-in for a forge's REST API, for tests. */

export type FakeRequest = {
  method: string
  /** Path and query. */
  url: string
  headers: Record<string, string | string[] | undefined>
  body: unknown
}

export type FakeReply = {
  status?: number
  body?: unknown
  headers?: Record<string, string>
}

export async function fakeServer(
  route: (request: FakeRequest, base: string) => FakeReply,
) {
  const requests: FakeRequest[] = []
  let base = ""
  const server = createServer((req, res) => {
    let raw = ""
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()))
    req.on("end", () => {
      const request = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        body: raw ? (JSON.parse(raw) as unknown) : undefined,
      }
      requests.push(request)
      const reply = route(request, base)
      res.writeHead(reply.status ?? 200, {
        "content-type": "application/json",
        ...reply.headers,
      })
      res.end(reply.body === undefined ? "" : JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    base,
    requests,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections()
        server.close(() => done())
      }),
  }
}
