import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { resetEnv } from "@/lib/env"

import { ASK_MARK } from "./ask"
import { CHANGE_MARK } from "./companion"
import { FINDING_MARK } from "./findings"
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

const get = (topic: string) =>
  handleDocs(new Request(`https://kaido.example/api/v1/docs/${topic}`), topic)

describe("a topic to look up", () => {
  it("is plain text that takes no key", async () => {
    for (const topic of TOPICS) {
      const response = get(topic)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/plain")
      expect(await response.text()).toBe(`${topicText(topic)}\n`)
    }
  })

  it("says which there are where there is none by that name", async () => {
    const response = get("constructor")
    expect(response.status).toBe(404)
    expect(await response.text()).toContain("other_repositories")
  })

  it("has the forms and addresses that Kaido reads", () => {
    expect(topicText("asking")).toContain(`${ASK_MARK} {"summary"`)
    expect(topicText("asking")).toContain("https://kaido.example/api/v1/ask")
    expect(topicText("access")).toContain("https://kaido.example/api/v1/access")
    expect(topicText("other_repositories")).toContain(CHANGE_MARK)
    expect(topicText("problems")).toContain(FINDING_MARK)
    // Whether there are tools of a PCP, only the task of a run says.
    expect(topicText("access")).not.toContain('"tools"')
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
