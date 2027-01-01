import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { resetEnv } from "@/lib/env"
import {
  BROKEN_TEST_RULE,
  FRESH_BASE_RULE,
  READING_RULE,
  TEST_RULE,
  WAITING_RULE,
} from "@/lib/strings/fix"
import { CLONE_PUBLIC_RULE } from "@/lib/strings/reads"
import { createTestDb, type TestDb } from "@/test/db"
import { makeOrg } from "@/test/factories"

import { ASK_MARK } from "./ask"
import { NEEDS_PERSON } from "./abandon"
import { CHANGE_MARK } from "./companion"
import { FINDING_MARK } from "./findings"
import { STILL_OPEN_RULE } from "./note"
import { handleDocs, topicText, TOPICS } from "./topics"
import { readWait } from "./wait"

const url = process.env.KAIDO_URL
beforeEach(() => {
  process.env.KAIDO_URL = "https://kaido.example"
  resetEnv()
})
afterEach(() => {
  process.env.KAIDO_URL = url
  resetEnv()
})

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

const get = (topic: string) =>
  handleDocs(
    test.db,
    new Request(`https://kaido.example/api/v1/docs/${topic}`),
    topic,
  )

describe("a topic to look up", () => {
  it("is plain text that takes no key", async () => {
    for (const topic of TOPICS.filter((one) => one !== "tools")) {
      const response = await get(topic)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/plain")
      expect(await response.text()).toBe(`${topicText(topic)}\n`)
    }
  })

  it("says which there are where there is none by that name", async () => {
    const response = await get("constructor")
    expect(response.status).toBe(404)
    expect(await response.text()).toContain("other_repositories")
  })

  it("tells of the tools of a PCP only where one is connected", async () => {
    const without = await get("tools")
    expect(without.status).toBe(404)
    expect(await without.text()).not.toContain("tools")
    const { id: orgId } = await makeOrg(test.db)
    await test.db.pcpConnection.create({
      data: {
        orgId,
        address: "https://pcp.example",
        metadata: {},
        clientId: "kaido",
        tokensBox: "sealed",
      },
    })
    const found = await get("tools")
    expect(found.status).toBe(200)
    expect(await found.text()).toContain("https://kaido.example/api/v1/tools")
    await test.db.pcpConnection.deleteMany()
  })

  it("has the forms and addresses that Kaido reads", () => {
    expect(topicText("asking")).toContain(`${ASK_MARK} {"summary"`)
    expect(topicText("asking")).toContain("https://kaido.example/api/v1/ask")
    expect(topicText("access")).toContain("https://kaido.example/api/v1/access")
    expect(topicText("kaido")).toContain("https://kaido.example/api/v1/read")
    expect(topicText("other_repositories")).toContain(CHANGE_MARK)
    expect(topicText("problems")).toContain(FINDING_MARK)
    // Whether there are tools of a PCP, only the task of a run says.
    expect(topicText("access")).not.toContain('"tools"')
  })

  it("holds each longer rule that a task only names", () => {
    const all = TOPICS.map(topicText).join("\n")
    for (const rule of [
      NEEDS_PERSON,
      STILL_OPEN_RULE.trim(),
      TEST_RULE,
      BROKEN_TEST_RULE,
      READING_RULE,
      WAITING_RULE,
      CLONE_PUBLIC_RULE,
      "rerun-failed-jobs",
      "/actions/artifacts/<artifact id>/zip",
      FRESH_BASE_RULE("<the branch your task names>"),
    ]) {
      expect(all).toContain(rule)
    }
  })

  it("has the ways to wait that Kaido reads", () => {
    const ways = [...topicText("waiting").matchAll(/^ {2}`([^`]+)`:/gm)].map(
      ([, way]) => way!.replace(/<[^>]*>/, "12"),
    )
    expect(ways).toEqual([
      "KAIDO-WAIT: 12 live",
      "KAIDO-WAIT: pull request 12",
      "KAIDO-WAIT: 12 merged",
      "KAIDO-WAIT: 12 pull_request",
    ])
    for (const way of ways) {
      expect(readWait(`${way}\nIt needs that.`)).not.toBeNull()
    }
  })
})
