import { resetRateLimits } from "@kaperkunde/security"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { handleKeylessReport } from "@/lib/core/portal/api"
import { reopenWith } from "@/lib/core/review/reopen"
import { issueMessage } from "@/lib/core/review/prompt"
import { lookAt } from "@/lib/core/review/run"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApiKey,
  makeApp,
  makeIssue,
  makeReport,
} from "@/test/factories"
import { useFakes } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"

import { handleReport } from "./api"
import {
  APP_LOGS_MAX,
  cleanLogs,
  findLog,
  logResponse,
  partOfLog,
  tick,
} from "./logs"

/** Log files that come with a report. */

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(() => {
  useFakes()
  resetRateLimits()
})

const MIB = 1024 * 1024
const DAY = 24 * 60 * 60 * 1000

async function setup() {
  const app = await makeApp(test.db)
  const { key } = await makeApiKey(test.db, app.id)
  const send = async (body: object, sendKey?: string) => {
    const response = await handleReport(
      test.db,
      new Request("http://localhost:3000/api/v1/reports", {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          ...(sendKey ? { "idempotency-key": sendKey } : {}),
        },
        body: JSON.stringify({
          reporter: "user-1",
          email: "sam@example.org",
          emailTrusted: true,
          text: "Sync fails",
          ...body,
        }),
      }),
    )
    return { status: response.status, body: await response.json() }
  }
  const stored = () =>
    test.db.reportLog.findMany({
      where: { report: { appId: app.id } },
      orderBy: { name: "asc" },
    })
  return { app, send, stored }
}

describe("a report with log files", () => {
  it("stores them without secrets and addresses, and says how many", async () => {
    const { send, stored } = await setup()
    const { status, body } = await send({
      logs: [
        {
          name: "../var/app.log",
          text: "start\u0000\nuser sam@example.org password=hunter2\n",
        },
        { name: "empty.log", text: " \n" },
      ],
    })
    expect(status).toBe(201)
    expect(body.logs).toBe(1)
    const [log, ...more] = await stored()
    expect(more).toEqual([])
    expect(log).toMatchObject({
      name: "app.log",
      text: "start\nuser [email] password=[redacted]\n",
    })
    expect(log!.bytes).toBe(log!.text.length)
  })

  it("says nothing of logs where none were sent", async () => {
    const { send } = await setup()
    expect((await send({})).body).not.toHaveProperty("logs")
  })

  it("stores them once when it is sent again", async () => {
    const { send, stored } = await setup()
    const logs = [{ name: "a.log", text: "x" }]
    const first = await send({ logs }, "one")
    expect(await send({ logs }, "one")).toEqual(first)
    expect(await stored()).toHaveLength(1)
  })

  it("takes them with a reply too", async () => {
    const { send, stored } = await setup()
    const { body } = await send({})
    const logs = [{ name: "a.log", text: "x" }]
    const reply = await send({ issueId: body.issue, text: "Here", logs })
    expect(reply.body).toMatchObject({ outcome: "reply", logs: 1 })
    expect(await stored()).toHaveLength(1)
  })

  it("takes a whole MiB full of quotes, and refuses more", async () => {
    const { app, send, stored } = await setup()
    const text = '"'.repeat(MIB)
    expect((await send({ logs: [{ name: "a", text }] })).status).toBe(201)
    const over = [
      [{ name: "a", text: `${text}x` }],
      // Counted in bytes, and together.
      [
        { name: "a", text: "é".repeat(MIB / 4) },
        { name: "b", text: "é".repeat(MIB / 4 + 1) },
      ],
      Array.from({ length: 6 }, () => ({ name: "a", text: "x" })),
      [{ name: "", text: "x" }],
      [{ name: "a", text: "x", encoding: "base64" }],
    ]
    for (const logs of over) {
      const refused = await send({ text: "Another", logs })
      expect(refused.status).toBe(400)
      expect(refused.body.field).toMatch(/^logs/)
    }
    expect(await stored()).toHaveLength(1)
    expect(await test.db.report.count({ where: { appId: app.id } })).toBe(1)
  })

  it("keeps the report without them once the app has too many", async () => {
    const { app, send, stored } = await setup()
    const issue = await makeIssue(test.db, { appId: app.id })
    const { id: reportId } = await makeReport(test.db, { issueId: issue.id })
    const full = { reportId, name: "old", text: "x" }
    await test.db.reportLog.create({
      data: { ...full, bytes: APP_LOGS_MAX.keyed },
    })
    const { status, body } = await send({ logs: [{ name: "a", text: "x" }] })
    expect([status, body.logs]).toEqual([201, 0])
    expect(await stored()).toHaveLength(1)
  })

  it("takes them without a key, in a room of their own", async () => {
    const app = await makeApp(test.db, {
      portalEnabled: true,
      portalKeyless: true,
      portalAskEmail: false,
      acceptedTrust: ["anonymous"],
    })
    const org = await test.db.organization.findUniqueOrThrow({
      where: { id: app.orgId },
    })
    const response = await handleKeylessReport(
      test.db,
      new Request("http://localhost:3000/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: "Sync fails after the update",
          logs: [{ name: "a.log", text: "x" }],
        }),
      }),
      { org: org.slug, app: app.slug },
    )
    expect(response.status).toBe(201)
    expect(
      await test.db.reportLog.findFirstOrThrow({
        where: { report: { appId: app.id } },
        include: { report: true },
      }),
    ).toMatchObject({ name: "a.log", report: { keyless: true } })
  })
})

describe("stored logs", () => {
  async function one(text = "x", name = "a.log") {
    const app = await makeApp(test.db)
    const issue = await makeIssue(test.db, { appId: app.id })
    const report = await makeReport(test.db, { issueId: issue.id })
    const log = await test.db.reportLog.create({
      data: { reportId: report.id, name, text, bytes: text.length },
    })
    return { app, issue, report, log }
  }
  const left = (id: string) => test.db.reportLog.count({ where: { id } })

  it("are deleted after 30 days", async () => {
    const { log } = await one()
    const after = (days: number) =>
      tick(test.db, new Date(log.createdAt.getTime() + days * DAY))
    await after(29)
    expect(await left(log.id)).toBe(1)
    await after(31)
    expect(await left(log.id)).toBe(0)
  })

  it("go with their report", async () => {
    const { report, log } = await one()
    await test.db.report.delete({ where: { id: report.id } })
    expect(await left(log.id)).toBe(0)
  })

  it("come along where a report is copied to an issue that opens again", async () => {
    const { app, issue, log } = await one("the log")
    const target = await makeIssue(test.db, {
      appId: app.id,
      status: "closed",
      closeReason: "fixed",
    })
    await reopenWith(test.db, { issue, target, now: new Date() })
    const copy = await test.db.reportLog.findFirstOrThrow({
      where: { report: { issueId: target.id } },
    })
    expect(copy).toMatchObject({ name: "a.log", text: "the log" })
    expect(copy.createdAt).toEqual(log.createdAt)
    expect(copy.id).not.toBe(log.id)
  })

  it("belong to their organization", async () => {
    const { app, log } = await one()
    const other = await makeApp(test.db)
    expect(await findLog(test.db, app.orgId, log.id)).not.toBeNull()
    expect(await findLog(test.db, other.orgId, log.id)).toBeNull()
  })

  it("are told to triage by name and size only", async () => {
    const { issue } = await one("inside the log", "a.log")
    const looked = await lookAt(test.db, issue.id, new Date())
    const prompt = JSON.stringify(looked)
    expect(prompt).toContain("a.log")
    expect(prompt).not.toContain("inside the log")
    const text = issueMessage({
      repos: [],
      moves: [],
      reads: [],
      candidates: [],
      issue: {
        ...issue,
        appName: "App",
        watchers: 0,
        reporters: 1,
        reports: looked!.issue.reports,
        notes: [],
        earlier: [],
      },
    })
    expect(text).toMatch(
      /Log files came with it.*\n<untrusted-\w+>\na\.log, 14 B/,
    )
  })

  it("are read by an agent of the team, a part at a time", async () => {
    const { app, issue, log } = await one("One\nTwo\nthree two")
    const admin = await makeAdmin(test.db)
    const { slug: organization } = await test.db.organization.findUniqueOrThrow(
      { where: { id: app.orgId } },
    )
    const call = (tool: string, args: object) =>
      mcpCall({ db: test.db, admin }, tool, { organization, ...args })
    const seen = JSON.stringify(
      await call("get_issue", { number: issue.number }),
    )
    expect(seen).toContain(log.id)
    expect(seen).not.toContain("three two")
    expect(
      JSON.stringify(
        await call("get_report_log", { id: log.id, search: "TWO" }),
      ),
    ).toContain("2: Two\\n3: three two")
  })
})

describe("what is shown of a log", () => {
  it("goes on where the part before ended", () => {
    const text = Array.from({ length: 9000 }, (_, i) => `line ${i}`).join("\n")
    const numbers: number[] = []
    let from: number | null = 1
    while (from) {
      const part = partOfLog(text, { from })
      expect(part.text.length).toBeLessThanOrEqual(20_000)
      numbers.push(...part.text.split("\n").map((line) => parseInt(line)))
      from = part.next
    }
    expect(numbers).toEqual(Array.from({ length: 9000 }, (_, i) => i + 1))
  })

  it("cuts a line that is too long, and still goes on", () => {
    const text = `${"x".repeat(50_000)}\nend`
    const first = partOfLog(text, {})
    expect(first.text).toMatch(/x \[trimmed\]$/)
    expect(first.next).toBe(2)
    expect(partOfLog(text, { from: 2 }).text).toBe("2: end")
  })

  it("is a text file, whatever its name says", () => {
    const sent = (name: string) =>
      logResponse({ name, text: "<script>" }, { download: true }).headers
    expect(sent('a".html').get("content-disposition")).toBe(
      'attachment; filename="a_.html.txt"',
    )
    expect(sent("a.log").get("content-type")).toBe("text/plain; charset=utf-8")
  })

  it("has a name on one line, without a path or an address", () => {
    const names = [
      "C:\\logs\\a.log",
      "a\nb\u202E.log",
      "sam@example.org.log",
      "/",
    ]
    expect(
      cleanLogs(names.map((name) => ({ name, text: "x" }))).map(
        ({ name }) => name,
      ),
    ).toEqual(["a.log", "ab.log", "[email]", "log-4.txt"])
  })
})
