import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import type { ForgeClient } from "../http"
import { fakeServer } from "../test-server"
import { readGithubStanding } from "./standing"

describe("whether a pull request on GitHub may be closed unasked", () => {
  let server: Awaited<ReturnType<typeof fakeServer>>
  let graph: object = {}
  let permission: { status?: number; body: object } = { body: {} }
  beforeAll(async () => {
    server = await fakeServer(({ url }) =>
      url.endsWith("/graphql") ? { body: graph } : permission,
    )
  })
  afterAll(() => server.close())

  const read = (
    author: object | null,
    { cross = false, reopened = 0 } = {},
  ) => {
    graph = {
      data: {
        repository: {
          pullRequest: {
            isCrossRepository: cross,
            author,
            timelineItems: { totalCount: reopened },
          },
        },
      },
    }
    const client: ForgeClient = {
      name: "GitHub",
      base: server.base,
      userGiven: false,
      authorization: async () => ok({ value: "Bearer token" }),
    }
    return readGithubStanding(client, "acme/web", 3)
  }
  const sam = { __typename: "User", login: "sam" }

  it.each([
    ["admin", true],
    ["write", true],
    ["read", false],
    ["none", false],
  ])("asks what a person may do here: %s", async (may, byTeam) => {
    permission = { body: { permission: may } }
    expect(await read(sam)).toMatchObject({ ok: true, byTeam, reopened: false })
    expect(server.requests.at(-1)?.url).toContain(
      "/repos/acme/web/collaborators/sam/permission",
    )
  })

  it("takes an app that pushed here for the team, and nobody from a fork", async () => {
    const bot = { __typename: "Bot", login: "renovate" }
    permission = { body: { permission: "admin" } }
    expect(await read(bot)).toMatchObject({ byTeam: true })
    expect(await read(bot, { cross: true })).toMatchObject({ byTeam: false })
    expect(await read(sam, { cross: true })).toMatchObject({ byTeam: false })
    expect(await read(null)).toMatchObject({ byTeam: false })
  })

  it("sees that it was opened again", async () => {
    permission = { body: { permission: "write" } }
    expect(await read(sam, { reopened: 1 })).toMatchObject({ reopened: true })
  })

  it("does not guess where GitHub does not tell", async () => {
    permission = { status: 404, body: {} }
    expect(await read(sam)).toMatchObject({ ok: true, byTeam: false })
    permission = { status: 403, body: {} }
    expect(await read(sam)).toMatchObject({ ok: false })
  })
})
