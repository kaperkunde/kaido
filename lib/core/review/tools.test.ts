import type { FakeLlm, FakeRequest } from "@kaperkunde/ai/testing"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { overrides } from "@/lib/core/overrides"
import { restrictTools } from "@/lib/core/pcp/apps"
import { finishPcp, startPcp } from "@/lib/core/pcp/connection"
import { PCP } from "@/lib/strings/pcp"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { fakePcp } from "@/test/fake-pcp"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

import { reviewIssue } from "./run"
import { LOOKUPS_MAX } from "./tools"

/** Triage that finds out which tools a fix needs, where a PCP is connected. */

let test: TestDb
let llm: FakeLlm
let restore: () => void
let pcp: ReturnType<typeof fakePcp>
let requests: FakeRequest[] = []
type Call = { name: string; args: Record<string, unknown> }
let script: Call[] = []

beforeAll(async () => {
  test = await createTestDb()
  llm = await createFakeLlm()
  restore = useLlmEnv(llm.baseURL)
})
afterAll(async () => {
  restore()
  await llm.close()
  await test.close()
})
beforeEach(() => {
  useFakes()
  pcp = fakePcp()
  overrides.pcp = pcp.fetch
  requests = []
  llm.setScript((request) => {
    requests.push(request)
    const call = script.length > 1 ? script.shift()! : script[0]!
    return { calls: [call] }
  })
})
afterEach(resetOverrides)

async function setUp({ connected = true, on = true } = {}) {
  const admin = await makeAdmin(test.db)
  const org = await makeOrg(test.db, { askUntrusted: false })
  const app = await makeApp(test.db, { orgId: org.id })
  const repo = await makeRepo(test.db, { appId: app.id, fixingEnabled: true })
  const issue = await makeIssue(test.db, { appId: app.id, reportCount: 1 })
  await makeReport(test.db, { issueId: issue.id, text: "The limit is wrong." })
  if (connected) {
    const now = new Date()
    const started = await startPcp(
      test.db,
      { orgId: org.id, address: "pcp.example", userId: admin.id },
      now,
    )
    if (!started.ok) throw new Error(started.message)
    const { searchParams: query } = pcp.agree(started.url)
    await finishPcp(
      test.db,
      {
        state: query.get("state")!,
        code: query.get("code"),
        iss: query.get("iss"),
        admin,
      },
      now,
    )
    const of = { orgId: org.id, slug: app.slug }
    if (!on) await restrictTools(test.db, { ...of, off: true }, now)
    pcp.asked.length = 0
  }
  return { repo, issue }
}

const verdict = (args: Record<string, unknown>): Call => ({
  name: "submit_verdict",
  args: {
    reasoning: "It names a limit.",
    title: "Limit",
    publicSummary: "A limit.",
    issueKind: "bug",
    ...args,
  },
})
const search: Call = { name: "search_tools", args: { query: "limits" } }
const need = (tool: string) => ({ tool, why: "To read the limit." })

async function review(issueId: string) {
  expect(await reviewIssue(test.db, { issueId })).toMatchObject({ ok: true })
  return test.db.verdict.findFirstOrThrow({ where: { issueId } })
}

describe("without tools", () => {
  it.each([
    ["no PCP is connected", { connected: false }],
    ["the app's switch is off", { on: false }],
  ])("hears nothing of them where %s", async (_, how) => {
    const { repo, issue } = await setUp(how)
    script = [
      verdict({ kind: "fix", repoId: repo.id, tools: [need("docs/find")] }),
    ]
    expect((await review(issue.id)).tools).toBeNull()
    expect(requests).toHaveLength(1)
    expect(requests[0]!.tools).toEqual(["submit_verdict"])
    expect(JSON.stringify(requests[0]!.body)).not.toMatch(
      /PCP|search_tools|server\/tool/,
    )
    expect(pcp.asked).toEqual([])
  })
})

describe("with tools", () => {
  it("looks them up, calls none, and names only what it was shown", async () => {
    const { repo, issue } = await setUp()
    script = [
      search,
      { name: "describe_tool", args: { tool: "docs/find" } },
      verdict({
        kind: "fix",
        repoId: repo.id,
        tools: [need("docs/find"), need("bank/pay"), { tool: 4 }],
      }),
    ]
    const stored = await review(issue.id)
    expect(stored.kind).toBe("fix")
    expect(stored.tools).toEqual([need("docs/find")])
    expect(requests[0]!.tools.sort()).toEqual([
      "describe_tool",
      "search_tools",
      "submit_verdict",
    ])
    // What a tool's server says is quoted.
    expect(requests[1]!.lastToolText).toMatch(/<untrusted-/)
    expect(pcp.ran).toEqual([])
    expect(await test.db.toolCall.count()).toBe(0)
  })

  it("keeps them on what a person is asked to approve", async () => {
    const { repo, issue } = await setUp()
    script = [
      search,
      verdict({
        kind: "human_review",
        recommended: {
          kind: "fix",
          repoId: repo.id,
          tools: [need("docs/find")],
        },
      }),
    ]
    expect((await review(issue.id)).recommended).toMatchObject({
      tools: [need("docs/find")],
    })
  })

  it("gives a verdict without a PCP that answers, and after enough looks", async () => {
    const down = await setUp()
    pcp.down = true
    script = [search, verdict({ kind: "fix", repoId: down.repo.id })]
    expect((await review(down.issue.id)).kind).toBe("fix")
    expect(requests[1]!.lastToolText).toContain("cannot be looked up now")

    pcp.down = false
    const many = await setUp()
    script = [
      ...Array.from({ length: LOOKUPS_MAX + 1 }, () => search),
      verdict({ kind: "fix", repoId: many.repo.id }),
    ]
    expect((await review(many.issue.id)).kind).toBe("fix")
    expect(
      pcp.asked.filter((one) => one === "POST /mcp").length,
    ).toBeGreaterThan(0)
  })

  it("lets no question name one unseen", async () => {
    const { issue } = await setUp()
    script = [
      search,
      verdict({ kind: "ask", question: "What does docs/find say?" }),
    ]
    const stored = await review(issue.id)
    expect(stored.kind).toBe("human_review")
    expect(stored.reasoning).toContain(PCP.named)
  })
})
