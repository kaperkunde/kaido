import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import type { ForgeClient } from "../http"
import { fakeServer } from "../test-server"
import { readGithubHistory } from "./history"

const check = (name: string, event: string | null = null) => ({
  __typename: "CheckRun",
  name,
  checkSuite: { workflowRun: event && { event } },
})
const status = (context: string) => ({ __typename: "StatusContext", context })

const commit = (
  oid: string,
  contexts: object[] | null,
  totalCount?: number,
) => ({
  commit: {
    oid,
    statusCheckRollup: contexts && {
      contexts: { totalCount: totalCount ?? contexts.length, nodes: contexts },
    },
  },
})
const answer = (own: object[], merged: object[] = [], errors?: object[]) => ({
  data: {
    repository: {
      pullRequest: { commits: { nodes: own } },
      pullRequests: {
        nodes: merged.map((last) => ({ commits: { nodes: [last] } })),
      },
    },
  },
  ...(errors ? { errors } : {}),
})

describe("which checks normally run on GitHub", () => {
  let server: Awaited<ReturnType<typeof fakeServer>>
  let body: object = {}
  beforeAll(async () => {
    server = await fakeServer(() => ({ body }))
  })
  afterAll(() => server.close())

  const read = () => {
    const client: ForgeClient = {
      name: "GitHub",
      base: server.base,
      userGiven: false,
      authorization: async () => ok({ value: "Bearer token" }),
    }
    return readGithubHistory(client, "acme/web", {
      number: 3,
      base: "main",
      except: "fix",
    })
  }

  it("takes the newest own commit whose pull request workflows ran", async () => {
    body = answer([
      commit("a", [check("old", "pull_request")]),
      commit("b", [check("test", "pull_request"), status("preview")]),
      // With conflicts only these ran.
      commit("c", [check("label", "pull_request_target"), status("preview")]),
      // The one being judged.
      commit("fix", [check("lint", "pull_request")]),
    ])
    expect(await read()).toMatchObject({
      ok: true,
      own: ["test", "preview"],
      commits: ["b"],
    })
    expect(server.requests.at(-1)?.body).toMatchObject({
      variables: { owner: "acme", name: "web", number: 3, base: "main" },
    })
  })

  it("lists what ran on those merged before, where all of it is known", async () => {
    body = answer(
      [commit("a", [status("preview")])],
      [
        commit("m1", [check("test")]),
        commit("m2", null),
        commit("m3", [], 120),
      ],
    )
    expect(await read()).toMatchObject({
      ok: true,
      own: null,
      merged: [["test"], []],
      commits: ["m1", "m2"],
    })
  })

  it("does without triggers it may not read, but not without checks", async () => {
    const refused = (part: string) => [
      { type: "FORBIDDEN", path: ["repository", "pullRequest", part] },
    ]
    body = answer([commit("a", [check("test")])], [], refused("workflowRun"))
    expect(await read()).toMatchObject({ ok: true, own: null })
    body = answer([commit("a", null)], [], refused("statusCheckRollup"))
    expect(await read()).toMatchObject({ ok: false, code: "FORBIDDEN" })
    body = { data: null, errors: [{ type: "RATE_LIMITED" }] }
    expect(await read()).toMatchObject({ ok: false, code: "RATE_LIMITED" })
  })
})
